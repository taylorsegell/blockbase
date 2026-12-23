// Runs the built catalog page in Chrome against a temporary catalog.
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { chromium } from 'playwright-core';
import { removeCatalog, tagCatalog } from '../../../../packages/core/test/tag-catalog.mjs';
import { startPreviewServer } from '../../dist/server/index.js';

/** The login service's port. It serves the user's own catalog. */
const SERVICE_PORT = 47821;

/** Throws unless the catalog is inside the temporary folder, so a test can never write to a real one. */
export async function assertTemporaryCatalog(root) {
  const [catalog, temporary] = await Promise.all([realpath(root), realpath(tmpdir())]);
  if (!catalog.startsWith(temporary + sep)) throw new Error(`The browser tests only use a catalog inside ${temporary}, not ${catalog}.`);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => (port === SERVICE_PORT ? freePort().then(resolve, reject) : resolve(port)));
    });
  });
}

async function launchChrome() {
  const executablePath = process.env.BLOCKBASE_TEST_BROWSER;
  try {
    return await chromium.launch(executablePath ? { executablePath, headless: true } : { channel: 'chrome', headless: true });
  } catch (error) {
    throw new Error(`The browser tests need Google Chrome. Install it, or set BLOCKBASE_TEST_BROWSER to a Chrome or Chromium program. ${error.message}`, { cause: error });
  }
}

/** Sets or removes environment variables, and returns a function that puts the old values back. */
function useEnvironment(values) {
  const apply = (entries) => {
    for (const [name, value] of Object.entries(entries)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
  const previous = Object.fromEntries(Object.keys(values).map((name) => [name, process.env[name]]));
  apply(values);
  return () => apply(previous);
}

/**
 * Starts a server and a browser on `root`. `close` stops both and leaves the catalog alone.
 * `agent` is an adapter for the agent panel; its workspace and stored threads are temporary.
 */
export async function openCatalog(root, { agent } = {}) {
  await assertTemporaryCatalog(root);
  const cache = await mkdtemp(join(tmpdir(), 'blockbase-browser-cache-'));
  const restore = useEnvironment({ BLOCKBASE_HOME: root, XDG_CACHE_HOME: cache, BLOCKBASE_AGENT_CONFIG: undefined, BLOCKBASE_HISTORY: undefined });
  const agentFiles = agent && await mkdtemp(join(tmpdir(), 'blockbase-browser-agent-'));
  let server;
  let browser;
  const close = async () => {
    await browser?.close();
    await server?.close();
    restore();
    for (const path of [cache, agentFiles]) if (path) await rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  };
  try {
    browser = await launchChrome();
    const panel = agent && { adapter: agent, workspace: join(agentFiles, 'workspace'), stateDir: join(agentFiles, 'state') };
    if (panel) await mkdir(panel.workspace);
    server = await startPreviewServer({ catalogRoot: root, port: await freePort(), ...(panel && { agent: panel }) });
    const health = await (await fetch(new URL('/api/health', server.url))).json();
    if (health.catalogRoot !== root) throw new Error(`The test server reports ${health.catalogRoot} instead of the temporary catalog.`);
    return { url: server.url, browser, close };
  } catch (error) {
    await close();
    throw error;
  }
}

/** A temporary catalog of small blocks, with a server and a browser. `blocks` maps a slug to its tags. */
export async function startHarness(blocks, options) {
  const root = await tagCatalog(blocks, options);
  try {
    const opened = await openCatalog(root);
    return {
      ...opened,
      root,
      close: async () => {
        await opened.close();
        await removeCatalog(root);
      },
    };
  } catch (error) {
    await removeCatalog(root);
    throw error;
  }
}
