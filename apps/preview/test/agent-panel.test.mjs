import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { importSource } from '@blockbase/core';
import { startPreviewServer } from '../dist/server/index.js';

async function freePort() {
  const probe = createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', resolve);
  });
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  return port;
}

test('the isolated sidebar origin serves the browser client and its scoped agent session', { timeout: 15_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'blockbase-agent-panel-'));
  const workspace = join(directory, 'workspace');
  const catalogRoot = join(directory, 'catalog');
  let preview;
  try {
    await mkdir(workspace);
    const component = join(directory, 'AgentFixture.tsx');
    await writeFile(component, "export function AgentFixture() { return <div>agent-panel-fixture-94</div>; }\n");
    await importSource(component, { catalogRoot, displayName: 'AgentFixture' });
    const args = [fileURLToPath(new URL('../../../packages/mcp/test/fixtures/agent-adapter.mjs', import.meta.url))];
    preview = await startPreviewServer({
      catalogRoot, port: await freePort(),
      agent: { workspace, adapter: { id: 'fixture', command: process.execPath, args } },
    });

    const { url } = await (await fetch(new URL('/api/agent-panel', preview.url))).json();
    const agentOrigin = new URL(url).origin;
    assert.notEqual(agentOrigin, new URL(preview.url).origin);
    assert.equal((await fetch(url)).status, 403);
    assert.equal((await fetch(url, {
      headers: { 'Sec-Fetch-Dest': 'iframe', Referer: 'http://127.0.0.1:1/' },
    })).status, 403);
    const frame = await fetch(url, { headers: { 'Sec-Fetch-Dest': 'iframe', Referer: preview.url } });
    assert.equal(frame.status, 200);
    assert.match(frame.headers.get('content-security-policy'), /frame-ancestors http:\/\/127.0.0.1:/);
    assert.equal(frame.headers.get('cache-control'), 'no-store');
    const html = await frame.text();
    const [, bundle] = html.match(/<script[^>]+src="([^"]+)"/);
    const script = await fetch(new URL(bundle, url));
    assert.equal(script.status, 200);
    assert.equal(script.headers.get('cross-origin-resource-policy'), 'same-origin');
    await script.body.cancel();
    const [, content] = html.match(/<meta name="blockbase-agent" content="([^"]+)"/);
    const { adapterId, token } = JSON.parse(content.replaceAll('&quot;', '"'));
    const base = `${agentOrigin}/api/agent/v1/sessions`;
    const post = (path, bearer, body, origin = agentOrigin) => fetch(base + path, {
      method: 'POST',
      headers: { Authorization: `Bearer ${bearer}`, Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const wrongOrigin = await post('', token, { adapterId }, new URL(preview.url).origin);
    assert.equal(wrongOrigin.status, 403);

    const connect = await post('', token, { adapterId });
    assert.equal(connect.status, 201);
    const { sessionId, token: sessionToken } = await connect.json();
    const paths = `/${sessionId}`;
    const headers = { Authorization: `Bearer ${sessionToken}` };
    const controller = new AbortController();
    const events = await fetch(base + paths + '/events', { headers, signal: controller.signal });
    const stream = events.body.pipeThrough(new TextDecoderStream()).getReader();
    try {
      const turn = await post(paths + '/turns', sessionToken, { clientTurnId: 'first', text: 'AgentFixture' });
      assert.equal(turn.status, 202);
      let transcript = '';
      while (!transcript.includes('"type":"turn.finished"')) {
        const { value, done } = await stream.read();
        assert(!done, 'agent stream ended before the fixture completed');
        transcript += value;
      }
      assert.match(transcript, /"type":"tool.finished"/);
      assert.match(transcript, /agent-panel-fixture-94/);
    } finally {
      controller.abort();
      assert.equal((await fetch(base + paths, { headers, method: 'DELETE' })).status, 204);
    }
  } finally {
    await preview?.close();
    await rm(directory, { recursive: true, force: true });
  }
});
