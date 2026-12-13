import { createInterface } from 'node:readline';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

// Scripted ACP adapter derived from `agent-adapter.mjs`. Its answer to a prompt is the exact text
// segments it received, as one JSON array, so tests can assert what the host sent to the model.
// When the user text segment is exactly `reply-fixed`, it answers `ok` instead.
const sessionId = 'echo-session';
const input = createInterface({ input: process.stdin });
const write = (packet) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...packet }) + '\n');
const reply = (id, result) => write({ id, result });
const chunk = (text) => write({
  method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } },
});
let catalog;

for await (const line of input) {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') {
    reply(id, { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { close: {} } } });
  }
  if (method === 'session/new') {
    // Start the scoped MCP subprocess as the real fixture does.
    const [{ command, args }] = params.mcpServers;
    catalog = new Client({ name: 'echo-fixture', version: '1' });
    await catalog.connect(new StdioClientTransport({ command, args }));
    reply(id, { sessionId });
  }
  if (method === 'session/prompt') {
    const segments = params.prompt.map(({ text }) => text);
    chunk(segments.at(-1) === 'reply-fixed' ? 'ok' : JSON.stringify(segments));
    reply(id, { stopReason: 'end_turn' });
  }
  if (method === 'session/close') {
    await catalog?.close();
    reply(id, {});
  }
}
