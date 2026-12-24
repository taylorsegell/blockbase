import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';

// Optional test switches; without them the fixture behaves exactly as before.
// TEST_FAIL_ONCE_MARKER: the first launch finds no marker file, creates it and exits before replying to initialize.
// TEST_STARTUP_DELAY_MS: wait this many milliseconds before replying to initialize.
const failOnce = process.env.TEST_FAIL_ONCE_MARKER;
if (failOnce && !existsSync(failOnce)) {
  writeFileSync(failOnce, 'launched\n');
  process.exit(1);
}
const startupDelay = Number(process.env.TEST_STARTUP_DELAY_MS ?? 0);
// Settings switches (all optional):
// TEST_CONFIG_OPTIONS: JSON array returned as `configOptions` from session/new.
// TEST_MODES: JSON array of mode ids returned as `modes.availableModes` from session/new.
// TEST_CALL_LOG: file receiving one JSON line per set_config_option, set_mode, prompt and close.
// TEST_ENV_DUMP: file receiving the variable names this process sees, whether ANTHROPIC_API_KEY equals
//   TEST_ENV_MARKER, and whether the MCP SDK's default child environment (used for the scoped MCP child) carries it.
// TEST_STDERR: text written to stderr at start. TEST_NEW_ERROR: JSON { code, message } returned by session/new.
// TEST_HANG=initialize: never answer initialize. TEST_SET_CONFIG_FAIL: set_config_option returns an error. TEST_SET_MODE_FAIL: set_mode returns an error.
// TEST_SET_CONFIG_DELAY_MS: wait this long before answering set_config_option.
// TEST_NEW_DUMP: file receiving the session/new `_meta` and MCP server names as JSON.
const vars = process.env;
const configOptions = vars.TEST_CONFIG_OPTIONS ? JSON.parse(vars.TEST_CONFIG_OPTIONS) : undefined;
const modeIds = vars.TEST_MODES ? JSON.parse(vars.TEST_MODES) : undefined;
const log = (entry) => { if (vars.TEST_CALL_LOG) appendFileSync(vars.TEST_CALL_LOG, JSON.stringify(entry) + '\n'); };
if (vars.TEST_STDERR) process.stderr.write(vars.TEST_STDERR + '\n');
// TEST_STDERR_ECHO_KEY: write the received ANTHROPIC_API_KEY value to stderr (tests that diagnostics redact a saved key).
if (vars.TEST_STDERR_ECHO_KEY) process.stderr.write(`adapter key in use: ${vars.ANTHROPIC_API_KEY}\n`);
if (vars.TEST_ENV_DUMP) {
  writeFileSync(vars.TEST_ENV_DUMP, JSON.stringify({
    names: Object.keys(vars).sort(),
    adapterHasMarker: Boolean(vars.TEST_ENV_MARKER) && vars.ANTHROPIC_API_KEY === vars.TEST_ENV_MARKER,
    mcpChildHasKey: 'ANTHROPIC_API_KEY' in getDefaultEnvironment(),
  }));
}

const sessionId = 'fixture-session';
const input = createInterface({ input: process.stdin });
const write = (packet) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...packet }) + '\n');
const reply = (id, result) => write({ id, result });
const update = (value) => write({ method: 'session/update', params: { sessionId, update: value } });
const chunk = (text) => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
let catalog;
let cancelled;
let deniedPrompt;
let selectionFile;
let pendingEdit;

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
  if (id === 'edit-permission') {
    if (result?.outcome?.optionId !== 'allow') throw new Error('The edit proposal tool was denied');
    await callTool('edit', 'propose_component_edit', { edits: pendingEdit.edits });
    // Tests alter the stored proposal, as a misbehaving adapter could.
    chunk(selectionFile);
    reply(pendingEdit.id, { stopReason: pendingEdit.stopReason });
    continue;
  }
  if (method === 'initialize') {
    if (vars.TEST_HANG === 'initialize') continue;
    if (startupDelay > 0) await delay(startupDelay);
    reply(id, { protocolVersion: Number(process.env.TEST_PROTOCOL ?? 1), agentCapabilities: { sessionCapabilities: { close: {} } } });
  }
  if (method === 'session/new') {
    if (vars.TEST_NEW_ERROR) {
      write({ id, error: JSON.parse(vars.TEST_NEW_ERROR) });
      continue;
    }
    if (vars.TEST_NEW_DUMP) writeFileSync(vars.TEST_NEW_DUMP, JSON.stringify({ meta: params._meta ?? null, servers: params.mcpServers.map(({ name }) => name) }));
    const [{ command, args }] = params.mcpServers;
    selectionFile = args[args.indexOf('--catalog-read-only') + 2];
    catalog = new Client({ name: 'fixture', version: '1' });
    await catalog.connect(new StdioClientTransport({ command, args }));
    reply(id, {
      sessionId,
      ...(configOptions && { configOptions }),
      ...(modeIds && { modes: { currentModeId: modeIds[0], availableModes: modeIds.map((mode) => ({ id: mode, name: mode })) } }),
    });
  }
  if (method === 'session/set_config_option') {
    log({ method, configId: params.configId, value: params.value });
    if (vars.TEST_SET_CONFIG_DELAY_MS) await delay(Number(vars.TEST_SET_CONFIG_DELAY_MS));
    if (vars.TEST_SET_CONFIG_FAIL) write({ id, error: { code: -32603, message: 'refused' } });
    else reply(id, { configOptions: (configOptions ?? []).map((option) => option.id === params.configId ? { ...option, currentValue: params.value } : option) });
    continue;
  }
  if (method === 'session/set_mode') {
    log({ method, modeId: params.modeId });
    if (vars.TEST_SET_MODE_FAIL) write({ id, error: { code: -32603, message: 'mode refused' } });
    else reply(id, {});
    continue;
  }
  if (method === 'session/prompt') {
    log({ method, parts: params.prompt.map((part) => part.text) });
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
    // `propose-edit <JSON edits>` asks for permission as a real adapter does; `propose-edit-cancelled` ends the turn as cancelled.
    const proposal = /^propose-edit(-cancelled)? (.*)$/s.exec(text);
    if (proposal) {
      pendingEdit = { id, edits: JSON.parse(proposal[2]), stopReason: proposal[1] ? 'cancelled' : 'end_turn' };
      write({
        id: 'edit-permission', method: 'session/request_permission',
        params: {
          sessionId, toolCall: { toolCallId: 'edit', title: 'mcp__blockbase__propose_component_edit' },
          options: [{ optionId: 'allow', kind: 'allow_once', name: 'Allow' }],
        },
      });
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
    if (tools.map((tool) => tool.name).sort().join() !== 'get_component,get_component_package,propose_component_edit,search_components') {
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
    log({ method });
    await catalog?.close();
    reply(id, {});
  }
}
