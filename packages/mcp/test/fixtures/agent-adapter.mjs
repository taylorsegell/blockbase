import { existsSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

// Optional test switches; without them the fixture behaves exactly as before.
// TEST_FAIL_ONCE_MARKER: the first launch finds no marker file, creates it and exits before replying to initialize.
// TEST_STARTUP_DELAY_MS: wait this many milliseconds before replying to initialize.
const failOnce = process.env.TEST_FAIL_ONCE_MARKER;
if (failOnce && !existsSync(failOnce)) {
  writeFileSync(failOnce, 'launched\n');
  process.exit(1);
}
const startupDelay = Number(process.env.TEST_STARTUP_DELAY_MS ?? 0);

const sessionId = 'fixture-session';
const input = createInterface({ input: process.stdin });
const write = (packet) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...packet }) + '\n');
const reply = (id, result) => write({ id, result });
const update = (value) => write({ method: 'session/update', params: { sessionId, update: value } });
const chunk = (text) => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
let catalog;
let cancelled;
let deniedPrompt;

async function callTool(toolCallId, name, args, useText = false) {
  update({ sessionUpdate: 'tool_call', toolCallId, title: name, rawInput: args, status: 'in_progress' });
  const result = await catalog.callTool({ name, arguments: args });
  update({
    sessionUpdate: 'tool_call_update', toolCallId,
    status: result.isError ? 'failed' : 'completed',
    rawOutput: useText || result.isError ? result.content : result,
  });
  return result;
}

for await (const line of input) {
  const { id, method, params, result } = JSON.parse(line);
  if (id === 'unsupported-probe') {
    if (result?.outcome?.outcome !== 'cancelled') throw new Error('Unknown tool was permitted');
    reply(deniedPrompt, { stopReason: 'end_turn' });
    continue;
  }
  if (method === 'initialize') {
    if (startupDelay > 0) await delay(startupDelay);
    reply(id, { protocolVersion: Number(process.env.TEST_PROTOCOL ?? 1), agentCapabilities: { sessionCapabilities: { close: {} } } });
  }
  if (method === 'session/new') {
    const [{ command, args }] = params.mcpServers;
    catalog = new Client({ name: 'fixture', version: '1' });
    await catalog.connect(new StdioClientTransport({ command, args }));
    reply(id, { sessionId });
  }
  if (method === 'session/prompt') {
    const { text } = params.prompt.at(-1);
    if (text === 'capture-project-context') {
      chunk(params.prompt[0].text.split('\n').at(-1));
      reply(id, { stopReason: 'end_turn' });
      continue;
    }
    if (text === 'prepare-adaptation') {
      const inspected = await callTool('destination', 'inspect_project', {});
      if (inspected.isError) throw new Error('Destination inspection failed');
      const proposal = await callTool('proposal', 'prepare_adaptation', {});
      if (proposal.isError) throw new Error('Proposal failed');
      chunk('Ready for approval');
      reply(id, { stopReason: 'end_turn' });
      continue;
    }
    if (text === 'read-selected' || text === 'wrong-revision') {
      const context = JSON.parse(params.prompt[0].text.split('\n').at(-1));
      if (context.view !== 'block') {
        chunk('No selected block');
        reply(id, { stopReason: 'end_turn' });
        continue;
      }
      const args = { id: context.block.componentId };
      if (text === 'wrong-revision') {
        await callTool('wrong-revision', 'get_component', { ...args, revision: `sha256:${'0'.repeat(64)}` });
        reply(id, { stopReason: 'end_turn' });
        continue;
      }
      await callTool('pinned-inspect', 'get_component', args);
      const result = await callTool('pinned-package', 'get_component_package', args);
      if (result.structuredContent) chunk(result.structuredContent.files[0].content);
      reply(id, { stopReason: 'end_turn' });
      continue;
    }
    if (text === 'disconnect') {
      await catalog.close();
      process.exit(0);
    }
    if (text === 'wait') {
      cancelled = id;
      chunk('waiting');
      continue;
    }
    const tools = (await catalog.listTools()).tools;
    if (tools.some(({ inputSchema }) => 'catalog_root' in inputSchema.properties || 'project_path' in inputSchema.properties)) {
      throw new Error('Catalog override in scoped MCP tools');
    }
    if (tools.map((tool) => tool.name).sort().join() !== 'get_component,get_component_package,search_components') {
      throw new Error('Unexpected tools in scoped MCP server');
    }
    if (text === 'evidence-errors') {
      await callTool('empty', 'search_components', { query: 'zxqv-nonexistent-fixture' }, true);
      await callTool('missing', 'get_component', { id: 'cmp_fixture_fixture-card', revision: `sha256:${'0'.repeat(64)}` });
      await callTool('invalid', 'get_component_package', { id: 'cmp_fixture_fixture-card', revision: 'invalid-revision' });
      deniedPrompt = id;
      write({
        id: 'unsupported-probe', method: 'session/request_permission',
        params: {
          sessionId, toolCall: { toolCallId: 'unsupported-1', title: 'unsupported_fixture_tool' },
          options: [{ optionId: 'allow', kind: 'allow_once', name: 'Allow' }],
        },
      });
      continue;
    }
    const search = await callTool('search-1', 'search_components', { query: text, catalog_root: '/bogus' }, true);
    const [{ componentId, revisionId }] = search.structuredContent.results;
    const args = { id: componentId, revision: revisionId, catalog_root: '/bogus' };
    const inspection = await callTool('inspect-1', 'get_component', args);
    if ('revisionPath' in inspection.structuredContent || 'packagePath' in inspection.structuredContent ||
        inspection.structuredContent.manifest.provenance.locator !== '<local source>') {
      throw new Error('Scoped inspection returned catalog paths');
    }
    const result = await callTool('read-1', 'get_component_package', args);
    if (result.structuredContent.manifest.provenance.locator !== '<local source>') {
      throw new Error('Scoped package returned the local source path');
    }
    const [{ content }] = result.structuredContent.files;
    chunk(content);
    reply(id, { stopReason: 'end_turn' });
  }
  if (method === 'session/cancel' && cancelled !== undefined) {
    reply(cancelled, { stopReason: 'cancelled' });
    cancelled = undefined;
  }
  if (method === 'session/close') {
    await catalog.close();
    reply(id, {});
  }
}
