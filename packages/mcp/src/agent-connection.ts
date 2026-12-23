import { spawn } from 'node:child_process';
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable, Writable } from 'node:stream';
import { client, methods, ndJsonStream, PROTOCOL_VERSION } from '@agentclientprotocol/sdk';

import { z } from 'zod';
import type { AgentDestination } from './agent-adaptation.js';
import { deleteEditProposal, readEditProposal } from './agent-edit.js';
import { createTail } from './agent-diagnostics.js';
import { agentContextText, type AgentTurnContext } from './agent-turn-context.js';
import { catalogToolError, catalogToolInput, catalogToolName, catalogToolResult, type AgentToolActivity } from './agent-tool-evidence.js';

export const SETUP_TIMEOUT = 15_000;
/** The probe's own setup budget (probe A8 branch "slowest cold run over 12 s"; provisional until the owner's A8a runs). */
export const PROBE_SETUP_TIMEOUT = 30_000;
const STOP_GRACE = 750;
const TEXT_EVENT_SIZE = 8192;
/** The fixed name a saved key is injected under (D6). */
export const ADAPTER_KEY_NAME = 'ANTHROPIC_API_KEY';
/**
 * Model default apply and live switch through `session/set_config_option` (probe A3). The SDK names the
 * method; the real adapter's acceptance is not yet observed, so this is a provisional choice awaiting the
 * owner. Setting it to `false` gives the plan's disabled branch: no apply and no live switch.
 */
export const MODEL_SWITCH_ENABLED = true;
/** Permission modes Blockbase may offer. `bypassPermissions` and `auto` are never offered. */
export const OFFERED_MODES = ['default', 'acceptEdits', 'plan'] as const;
/**
 * Claude Agent SDK options forwarded by claude-agent-acp from `session/new` `_meta.claudeCode.options`.
 * The session loads none of the user's, project's or local Claude settings (so no personal skills, hooks or
 * MCP servers), no built-in tools (shell, files, web), and only the MCP servers passed in `mcpServers`.
 * Sign-in is unaffected: the adapter still uses the user's existing Claude login. Adapters that do not
 * read `_meta` ignore it; the requestPermission handler stays the second line of defence either way.
 */
export const SESSION_ISOLATION_META = Object.freeze({
  claudeCode: Object.freeze({
    options: Object.freeze({ settingSources: Object.freeze([]), tools: Object.freeze([]), strictMcpConfig: true }),
  }),
});

export type Reason =
  | 'binary_missing' | 'timeout' | 'protocol_mismatch' | 'unsupported_capability'
  | 'session_limit' | 'host_closing' | 'busy' | 'unknown';

export type AgentCapabilities = {
  checkedAt: string;
  models: null | { current: string | null; options: { id: string; name: string }[] };
  modes: { id: string; name: string }[];
  currentMode: string | null;
};

export type ConnectOptions = {
  /** The saved key; injected as `ANTHROPIC_API_KEY` over the inherited and config environment. */
  apiKey?: string;
  /** The saved default model, applied after `session/new` when the adapter lists it. */
  modelId?: string;
  /** The saved permission mode, applied when offered (D4); otherwise the config `modeId` behaves as before. */
  modeId?: string;
  /** Setup budget for `initialize` and `session/new` (default 15 s; the probe uses 30 s). */
  setupTimeoutMs?: number;
};

export type AgentAdapter = {
  id: string;
  command: string;
  args?: string[];
  env?: NodeJS.ProcessEnv;
  modeId?: string;
};

export type AgentEvent =
  | { type: 'turn.context'; payload: AgentTurnContext }
  | { type: 'message.delta'; payload: { text: string } }
  | { type: 'tool.started' | 'tool.updated' | 'tool.finished'; payload: AgentToolActivity }
  | { type: 'turn.finished'; payload: { reason: 'completed' | 'cancelled' | 'failed' | 'disconnected'; stopReason?: string } };

export class UnsupportedCapability extends Error {
  stderr = '';
  constructor(message: string, readonly reason: Reason = 'unsupported_capability') { super(message); }
}

/** Any other setup failure. `reason` is a fixed code from certain evidence only; `stderr` is the raw tail (redact before use). */
export class AgentSetupError extends Error {
  constructor(readonly reason: Reason, readonly stderr: string) { super(reason); }
}

/**
 * The adapter environment: inherited, then config `adapter.env`, then the saved key. On Windows, names
 * match case-insensitively so `Path` and `PATH` never both survive. The inputs are not modified.
 */
export function buildAdapterEnv(
  base: NodeJS.ProcessEnv | Record<string, string | undefined>,
  configEnv: Record<string, string | undefined> | undefined,
  apiKey: string | undefined,
  platform: NodeJS.Platform | string = process.platform,
): Record<string, string> {
  const result: Record<string, string> = {};
  const fold = platform === 'win32';
  const set = (name: string, value: string | undefined) => {
    if (value === undefined) return;
    if (fold) {
      for (const existing of Object.keys(result)) if (existing.toLowerCase() === name.toLowerCase()) delete result[existing];
    }
    result[name] = value;
  };
  for (const [name, value] of Object.entries(base)) set(name, value);
  for (const [name, value] of Object.entries(configEnv ?? {})) set(name, value);
  if (apiKey) set(ADAPTER_KEY_NAME, apiKey);
  return result;
}

/** Maps a setup failure to a reason from certain evidence only; everything else is `unknown`. Never reads message text. */
export function classifyFailure(error: unknown, spawnError?: NodeJS.ErrnoException, timedOut = false): Reason {
  if (spawnError?.code === 'ENOENT') return 'binary_missing';
  if (timedOut) return 'timeout';
  if (error instanceof UnsupportedCapability) return error.reason;
  if (error instanceof AgentSetupError) return error.reason;
  return 'unknown';
}

const optionSchema = z.object({ value: z.string().min(1).max(200), name: z.string().max(400) }).passthrough();
const selectSchema = z.object({
  id: z.string().min(1).max(200),
  category: z.string().nullish(),
  type: z.literal('select'),
  currentValue: z.string().max(200).nullish(),
  options: z.array(z.union([optionSchema, z.object({ group: z.string(), options: z.array(optionSchema) }).passthrough()])),
}).passthrough();
const modesSchema = z.object({
  currentModeId: z.string().max(200).nullish(),
  availableModes: z.array(z.object({ id: z.string().min(1).max(200), name: z.string().max(400) }).passthrough()),
}).passthrough();

/** Reads model and mode capabilities from a `session/new` result. A malformed block yields `null` rather than an error. */
export function parseCapabilities(result: unknown): (AgentCapabilities & { modelConfigId?: string }) | null {
  try {
    const source = (result ?? {}) as { configOptions?: unknown; modes?: unknown };
    const options = Array.isArray(source.configOptions) ? source.configOptions : [];
    const rawModel = options.find((option) => option && typeof option === 'object'
      && ((option as { category?: unknown }).category === 'model' || (option as { id?: unknown }).id === 'model'));
    let models: AgentCapabilities['models'] = null;
    let modelConfigId: string | undefined;
    if (rawModel) {
      const parsed = selectSchema.parse(rawModel);
      const flat = parsed.options.flatMap((entry) => 'value' in entry ? [entry as z.infer<typeof optionSchema>] : (entry as { options: z.infer<typeof optionSchema>[] }).options);
      models = {
        current: parsed.currentValue ?? null,
        options: flat.slice(0, 100).map(({ value, name }) => ({ id: value, name: name.slice(0, 120) })),
      };
      modelConfigId = parsed.id;
    }
    const modes = source.modes === undefined || source.modes === null ? undefined : modesSchema.parse(source.modes);
    return {
      checkedAt: new Date().toISOString(),
      models,
      modes: (modes?.availableModes ?? [])
        .filter(({ id }) => (OFFERED_MODES as readonly string[]).includes(id))
        .map(({ id, name }) => ({ id, name: name.slice(0, 120) })),
      currentMode: modes?.currentModeId ?? null,
      ...(modelConfigId && { modelConfigId }),
    };
  } catch {
    return null;
  }
}

export class ModelUnavailable extends Error {}

export async function connectAgent(
  adapter: AgentAdapter,
  workspace: string,
  catalogRoot: string,
  onEvent: (event: AgentEvent) => void,
  onDisconnect: () => void,
  signal: AbortSignal,
  destinations: AgentDestination[] = [],
  options: ConnectOptions = {},
) {
  const scopeDirectory = await mkdtemp(join(tmpdir(), 'blockbase-agent-scope-'));
  const selectionFile = join(scopeDirectory, 'selection.json');
  await writeFile(selectionFile, 'null', { mode: 0o600 });
  const destinationsFile = join(scopeDirectory, 'destinations.json');
  if (destinations.length) await writeFile(destinationsFile, JSON.stringify(destinations), { mode: 0o600 });
  const grouped = process.platform !== 'win32';
  const child = spawn(adapter.command, adapter.args ?? [], {
    cwd: workspace,
    env: buildAdapterEnv(process.env, adapter.env, options.apiKey),
    detached: grouped,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  // Stderr is always drained into a bounded tail and never forwarded.
  const tail = createTail();
  child.stderr.on('data', (chunk: Buffer) => tail.push(chunk));
  let spawnError: NodeJS.ErrnoException | undefined;
  child.once('error', (error) => { spawnError ??= error; });
  const exited = new Promise<void>((resolve) => child.once('close', () => resolve()));
  let providerSessionId: string | undefined;
  let canClose = false;
  const trackedTools = new Map<string, NonNullable<ReturnType<typeof catalogToolName>>>();
  const blocked = new Set<string>();
  let allowProposal = false;

  const connection = client()
    .onRequest(methods.client.session.requestPermission, ({ params: { sessionId, toolCall, options } }) => {
      const { toolCallId } = toolCall;
      const known = catalogToolName(toolCall.title ?? undefined);
      const allowOnce = options.find((option) => option.kind === 'allow_once');
      if (sessionId !== providerSessionId || toolCallId.length > 256) return { outcome: { outcome: 'cancelled' } };
      const allowed = known && (allowProposal || (known !== 'inspect_project' && known !== 'prepare_adaptation'));
      if (allowed && allowOnce) return { outcome: { outcome: 'selected', optionId: allowOnce.optionId } };
      if (!allowed && blocked.size < 128 && !blocked.has(toolCallId)) {
        blocked.add(toolCallId);
        onEvent({
          type: 'tool.finished',
          payload: { toolCallId, title: 'unsupported', status: 'failed', result: catalogToolError('UNSUPPORTED_TOOL') },
        });
      }
      return { outcome: { outcome: 'cancelled' } };
    })
    .onNotification(methods.client.session.update, ({ params: { sessionId, update } }) => {
      if (sessionId !== providerSessionId) return;
      if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') {
        const { text } = update.content;
        for (let offset = 0; offset < text.length; offset += TEXT_EVENT_SIZE) {
          onEvent({ type: 'message.delta', payload: { text: text.slice(offset, offset + TEXT_EVENT_SIZE) } });
        }
      }
      if (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update') return;
      const { toolCallId, status, rawInput, rawOutput } = update;
      if (toolCallId.length > 256) return;
      const started = update.sessionUpdate === 'tool_call';
      const title = started ? catalogToolName(update.title) : trackedTools.get(toolCallId);
      if (!title) return;
      const done = status === 'completed' || status === 'failed';
      const input = catalogToolInput(title, rawInput);
      if (started) {
        if (trackedTools.size >= 128) return;
        trackedTools.set(toolCallId, title);
        onEvent({ type: 'tool.started', payload: { toolCallId, title, ...(status && { status }), ...(input && { input }) } });
        if (!done) return;
      }
      const result = done ? catalogToolResult(title, rawOutput, status === 'failed') : undefined;
      if (done) trackedTools.delete(toolCallId);
      onEvent({
        type: done ? 'tool.finished' : 'tool.updated',
        payload: { toolCallId, ...(status && { status }), ...(input && { input }), ...(result && { result }) },
      });
    })
    .connect(ndJsonStream(
      Writable.toWeb(child.stdin),
      Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
    ));

  let stopping: Promise<void> | undefined;
  function stop(graceful: boolean): Promise<void> {
    stopping ??= (async () => {
      if (graceful && canClose && providerSessionId && !connection.signal.aborted) {
        await connection.agent.request(methods.agent.session.close, { sessionId: providerSessionId }, {
          cancellationSignal: AbortSignal.timeout(STOP_GRACE), stopWaitingOnCancel: true,
        }).catch(() => undefined);
      }
      connection.close();
      child.stdin.end();
      const kill = (signal: NodeJS.Signals) => {
        if (!child.pid) return;
        try {
          if (grouped) process.kill(-child.pid, signal);
          else child.kill(signal);
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code === 'ESRCH') return;
          if (code !== 'EPERM') throw error;
          // macOS can report EPERM for the group of an already-exited leader.
          if (child.exitCode === null && child.signalCode === null) child.kill(signal);
        }
      };
      kill('SIGTERM');
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([exited, new Promise<void>((resolve) => { timer = setTimeout(resolve, STOP_GRACE); })]);
        kill('SIGKILL');
        await exited;
      } finally {
        clearTimeout(timer);
        await rm(scopeDirectory, { recursive: true, force: true });
      }
    })();
    return stopping;
  }

  const disconnected = () => {
    if (stopping) return;
    void stop(false).catch(() => undefined);
    onDisconnect();
  };
  child.once('error', disconnected);
  child.stdin.on('error', disconnected);
  void connection.closed.then(disconnected);

  const setupTimer = AbortSignal.timeout(options.setupTimeoutMs ?? SETUP_TIMEOUT);
  const setup = { cancellationSignal: AbortSignal.any([signal, setupTimer]), stopWaitingOnCancel: true };
  let protocolVersion: number | undefined;
  let adapterVersion: string | undefined;
  try {
    const info = await connection.agent.request(methods.agent.initialize, {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: {},
    }, setup);
    protocolVersion = info.protocolVersion;
    adapterVersion = typeof info.agentInfo?.version === 'string' ? info.agentInfo.version.slice(0, 80) : undefined;
    if (info.protocolVersion !== PROTOCOL_VERSION) throw new UnsupportedCapability('The adapter must negotiate ACP v1.', 'protocol_mismatch');
    // ACP stdio MCP is implicit. Runtimes can decline MCP entirely by failing session setup.
    const session = await connection.agent.request(methods.agent.session.new, {
      cwd: workspace,
      mcpServers: [{
        name: 'blockbase',
        command: process.execPath,
        args: [fileURLToPath(new URL('./index.js', import.meta.url)), '--catalog-read-only', catalogRoot, selectionFile, ...(destinations.length ? [destinationsFile] : [])],
        env: [],
      }],
      _meta: SESSION_ISOLATION_META,
    }, setup);
    providerSessionId = session.sessionId;
    canClose = info.agentCapabilities?.sessionCapabilities?.close != null;
    const parsed = parseCapabilities(session);
    const modelConfigId = parsed?.modelConfigId;
    const capabilities: AgentCapabilities | null = parsed && {
      checkedAt: parsed.checkedAt, models: parsed.models, modes: parsed.modes, currentMode: parsed.currentMode,
    };
    // A saved mode wins when it is allowed and offered (D4); otherwise the config mode keeps today's behavior.
    const savedMode = options.modeId && capabilities?.modes.some(({ id }) => id === options.modeId) ? options.modeId : undefined;
    if (!savedMode && adapter.modeId && !session.modes?.availableModes.some((mode) => mode.id === adapter.modeId)) {
      throw new UnsupportedCapability('The configured adapter mode is unavailable.');
    }
    if (savedMode) {
      // A saved mode the adapter lists but refuses never fails the connect: the session keeps the adapter's
      // current mode and the refusal goes into the diagnostics tail.
      try {
        await connection.agent.request('session/set_mode', { sessionId: providerSessionId, modeId: savedMode }, setup);
        if (capabilities) capabilities.currentMode = savedMode;
      } catch {
        if (setupTimer.aborted || signal.aborted) throw new AgentSetupError(setupTimer.aborted ? 'timeout' : 'unknown', tail.read());
        tail.push(`\n[blockbase] The adapter refused the saved permission mode "${savedMode}"; the session keeps its current mode.\n`);
      }
    } else if (adapter.modeId) {
      // A config mode keeps today's behavior: a refusal fails the connect.
      await connection.agent.request('session/set_mode', { sessionId: providerSessionId, modeId: adapter.modeId }, setup);
      if (capabilities) capabilities.currentMode = adapter.modeId;
    }
    const sessionId = providerSessionId;
    // The saved default model: applied when listed and different; a refusal is recorded, never fatal.
    let modelApply: 'applied' | 'failed' | 'skipped' = 'skipped';
    const models = capabilities?.models;
    if (MODEL_SWITCH_ENABLED && options.modelId && models && modelConfigId && models.current !== options.modelId
        && models.options.some(({ id }) => id === options.modelId)) {
      try {
        await connection.agent.request(methods.agent.session.setConfigOption, { sessionId, configId: modelConfigId, value: options.modelId }, setup);
        models.current = options.modelId;
        modelApply = 'applied';
      } catch {
        if (setupTimer.aborted || signal.aborted) throw new AgentSetupError(setupTimer.aborted ? 'timeout' : 'unknown', tail.read());
        modelApply = 'failed';
      }
    }
    return {
      capabilities,
      protocolVersion,
      adapterVersion,
      modelApply,
      stderrTail: () => tail.read(),
      /** Switches the model between turns. Rejects with `ModelUnavailable` when the adapter offers no model option or does not list the id. */
      async setModel(modelId: string) {
        if (!MODEL_SWITCH_ENABLED || !models || !modelConfigId || !models.options.some(({ id }) => id === modelId)) throw new ModelUnavailable();
        await connection.agent.request(methods.agent.session.setConfigOption, { sessionId, configId: modelConfigId, value: modelId }, {
          cancellationSignal: AbortSignal.timeout(SETUP_TIMEOUT), stopWaitingOnCancel: true,
        });
        models.current = modelId;
        return models.current;
      },
      async prepareContext(context?: AgentTurnContext) {
        const staging = selectionFile + '.next';
        const selected = context?.view === 'block' ? { ...context.block, destinationId: context.destinationId } : null;
        allowProposal = destinations.some(({ id }) => selected?.destinationId === id);
        await deleteEditProposal(selectionFile);
        await writeFile(staging, JSON.stringify(selected), { mode: 0o600 });
        await rename(staging, selectionFile);
      },
      /** The edit the scoped tool proposed during the latest turn. Untrusted: the caller checks it again. */
      readEdit: () => readEditProposal(selectionFile),
      discardEdit: () => deleteEditProposal(selectionFile),
      /** Prompt parts: the context part, then the instructions block (only when given), then the user's text. */
      prompt(text: string, context?: AgentTurnContext, instructionsBlock?: string) {
        trackedTools.clear();
        blocked.clear();
        return connection.agent.request(methods.agent.session.prompt, {
          sessionId,
          prompt: [
            ...(context ? [{ type: 'text' as const, text: agentContextText(context) }] : []),
            ...(instructionsBlock ? [{ type: 'text' as const, text: instructionsBlock }] : []),
            { type: 'text', text },
          ],
        });
      },
      cancel() { return connection.agent.notify(methods.agent.session.cancel, { sessionId }); },
      disconnected: () => connection.signal.aborted,
      stop,
    };
  } catch (error) {
    await stop(false);
    const reason = classifyFailure(error, spawnError, setupTimer.aborted && !signal.aborted);
    if (error instanceof UnsupportedCapability) {
      error.stderr = tail.read();
      throw error;
    }
    if (reason === 'unknown' && signal.aborted) throw error;
    throw new AgentSetupError(reason, tail.read());
  }
}
