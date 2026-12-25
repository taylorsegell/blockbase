import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { startAgentHost, type AgentBrowserSurface, type AgentHostOptions } from '@blockbase/mcp/agent-host';
import type { Plugin } from 'vite';

const PANEL = '/agent-panel/';
type PanelConfig = Pick<AgentHostOptions, 'workspace' | 'adapter' | 'destination' | 'destinations' | 'stateDir' | 'persistence'>;

function escapeAttribute(value: string) {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

export async function startAgentPanel(
  catalogRoot: string,
  previewRoot: string,
  getCatalogOrigins: () => readonly string[],
  input?: PanelConfig,
) {
  const path = process.env.BLOCKBASE_AGENT_CONFIG;
  if (!input && !path) return;
  const config: PanelConfig = input ?? JSON.parse(await readFile(path!, 'utf8'));
  const dist = join(previewRoot, 'dist', 'agent-panel');
  const html = await readFile(join(dist, 'index.html'), 'utf8');
  const assets = new Map<string, { body: Buffer; type: string }>();
  for (const name of await readdir(join(dist, 'assets'))) {
    const type = name.endsWith('.js') ? 'text/javascript' : name.endsWith('.css') ? 'text/css' : name.endsWith('.woff2') ? 'font/woff2' : undefined;
    if (type) assets.set(`${PANEL}assets/${name}`, { body: await readFile(join(dist, 'assets', name)), type });
  }

  const surface: AgentBrowserSurface = (req, res, token) => {
    if (!req.url?.startsWith(PANEL)) return false;
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (req.url === PANEL) {
      // Only an exact Referer match counts, and the matched permitted origin (never the raw header)
      // becomes parentOrigin and the single frame-ancestors value.
      const referer = req.headers.referer;
      const parentOrigin = getCatalogOrigins().find((origin) => referer === `${origin}/`);
      if (!parentOrigin || req.headers['sec-fetch-dest'] !== 'iframe') {
        res.writeHead(403).end();
        return true;
      }
      const supplied = escapeAttribute(JSON.stringify({ token, parentOrigin, adapterId: config.adapter.id, destinations: (config.destinations ?? (config.destination ? [config.destination] : [])).map(({ id, label }) => ({ id, label })) }));
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': `default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; frame-ancestors ${parentOrigin}; base-uri 'none'; form-action 'none'`,
      });
      res.end(html.replace('__BLOCKBASE_AGENT_CONFIG__', () => supplied));
      return true;
    }
    const asset = assets.get(req.url);
    if (asset) {
      res.writeHead(200, { 'Content-Type': asset.type, 'Cross-Origin-Resource-Policy': 'same-origin' });
      res.end(asset.body);
    } else {
      res.writeHead(404).end();
    }
    return true;
  };

  const host = await startAgentHost({
    adapter: config.adapter, workspace: config.workspace, destination: config.destination, destinations: config.destinations,
    stateDir: config.stateDir, persistence: config.persistence, catalogRoot,
  }, surface);
  return { url: host.url + PANEL, close: host.close };
}

/**
 * The http origins the catalog page may be served from on `port`: 127.0.0.1, localhost and each
 * configured allowed host. Entries that are not plain hostnames are skipped, including Vite's
 * dot-prefixed subdomain wildcards and `true`, so the panel never widens beyond exact hosts.
 */
export function catalogOrigins(port: number, allowedHosts: readonly unknown[] = []) {
  const origins = new Set<string>();
  for (const entry of ['127.0.0.1', 'localhost', ...allowedHosts]) {
    if (typeof entry !== 'string' || !entry || entry.startsWith('.')) continue;
    let parsed: URL;
    try {
      parsed = new URL(`http://${entry}`);
    } catch {
      continue;
    }
    // A plain hostname round-trips unchanged apart from case; anything carrying a port, path,
    // credentials or other syntax does not.
    if (parsed.hostname !== entry.toLowerCase() || parsed.host !== parsed.hostname) continue;
    parsed.port = String(port);
    origins.add(parsed.origin);
  }
  return [...origins];
}

export function agentPanelDiscovery(getUrl: () => string | undefined): Plugin {
  return {
    name: 'blockbase-agent-panel',
    enforce: 'pre',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.method !== 'GET' || req.url !== '/api/agent-panel') return next();
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ url: getUrl() ?? null }));
      });
    },
  };
}
