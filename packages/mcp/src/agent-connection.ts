import { spawn } from 'node:child_process';
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable, Writable } from 'node:stream';
import { client, methods, ndJsonStream, PROTOCOL_VERSION } from '@agentclientprotocol/sdk';

import type { AgentDestination } from './agent-adaptation.js';
import { agentContextText, type AgentTurnContext } from './agent-turn-context.js';
import { catalogToolError, catalogToolInput, catalogToolName, catalogToolResult, type AgentToolActivity } from './agent-tool-evidence.js';

const SETUP_TIMEOUT = 15_000;
const STOP_GRACE = 750;
const TEXT_EVENT_SIZE = 8192;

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

export class UnsupportedCapability extends Error {}

export async function connectAgent(
  adapter: AgentAdapter,
  workspace: string,
  catalogRoot: string,
  onEvent: (event: AgentEvent) => void,
  onDisconnect: () => void,
  signal: AbortSignal,
  destinations: AgentDestination[] = [],
) {
  const scopeDirectory = await mkdtemp(join(tmpdir(), 'blockbase-agent-scope-'));
  const selectionFile = join(scopeDirectory, 'selection.json');
  await writeFile(selectionFile, 'null', { mode: 0o600 });
  const destinationsFile = join(scopeDirectory, 'destinations.json');
  if (destinations.length) await writeFile(destinationsFile, JSON.stringify(destinations), { mode: 0o600 });
  const grouped = process.platform !== 'win32';
  const child = spawn(adapter.command, adapter.args ?? [], {
    cwd: workspace,
    env: adapter.env ?? process.env,
    detached: grouped,
    stdio: ['pipe', 'pipe', 'ignore'],
  });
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

  const setup = { cancellationSignal: AbortSignal.any([signal, AbortSignal.timeout(SETUP_TIMEOUT)]), stopWaitingOnCancel: true };
  try {
    const info = await connection.agent.request(methods.agent.initialize, {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: {},
    }, setup);
    if (info.protocolVersion !== PROTOCOL_VERSION) throw new UnsupportedCapability('The adapter must negotiate ACP v1.');
    // ACP stdio MCP is implicit. Runtimes can decline MCP entirely by failing session setup.
    const session = await connection.agent.request(methods.agent.session.new, {
      cwd: workspace,
      mcpServers: [{
        name: 'blockbase',
        command: process.execPath,
        args: [fileURLToPath(new URL('./index.js', import.meta.url)), '--catalog-read-only', catalogRoot, selectionFile, ...(destinations.length ? [destinationsFile] : [])],
        env: [],
      }],
    }, setup);
    providerSessionId = session.sessionId;
    canClose = info.agentCapabilities?.sessionCapabilities?.close != null;
    if (adapter.modeId) {
      if (!session.modes?.availableModes.some((mode) => mode.id === adapter.modeId)) {
        throw new UnsupportedCapability('The configured adapter mode is unavailable.');
      }
      await connection.agent.request('session/set_mode', { sessionId: providerSessionId, modeId: adapter.modeId }, setup);
    }
    const sessionId = providerSessionId;
    return {
      async prepareContext(context?: AgentTurnContext) {
        const staging = selectionFile + '.next';
        const selected = context?.view === 'block' ? { ...context.block, destinationId: context.destinationId } : null;
        allowProposal = destinations.some(({ id }) => selected?.destinationId === id);
        await writeFile(staging, JSON.stringify(selected), { mode: 0o600 });
        await rename(staging, selectionFile);
      },
      prompt(text: string, context?: AgentTurnContext) {
        trackedTools.clear();
        blocked.clear();
        return connection.agent.request(methods.agent.session.prompt, {
          sessionId,
          prompt: [
            ...(context ? [{ type: 'text' as const, text: agentContextText(context) }] : []),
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
    throw error;
  }
}
