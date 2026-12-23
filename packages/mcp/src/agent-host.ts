import { existsSync } from 'node:fs';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readdir, realpath, rm } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir } from 'node:os';
import { prepareProjectAttachment, type ProjectAttachment } from './agent-project-context.js';
import { basename, dirname, join, sep } from 'node:path';
import { IndexError, applyComponentEdit, inspectComponent, prepareComponentEdit } from '@blockbase/core';
import { z } from 'zod';
import {
  AgentSetupError, ModelUnavailable, PROBE_SETUP_TIMEOUT, UnsupportedCapability, buildAdapterEnv, classifyFailure, connectAgent,
  type AgentAdapter, type AgentCapabilities, type AgentEvent, type ConnectOptions, type Reason,
} from './agent-connection.js';
import { buildDiagnostics, secretEnvironmentValues } from './agent-diagnostics.js';
import { CREDENTIALS_FILE, createKeyStore, keyStorageFromEnvironment, type KeyStore } from './agent-key-store.js';
import { ALLOWED_MODES, createSettingsStore, isAllowedMode, validateInstructionText, type AdapterSettings, type SettingsStore } from './agent-settings.js';
import { AgentAdaptationError, applyAgentAdaptation, destinationSchema, prepareAgentAdaptation, resolveDestination, type AgentDestination } from './agent-adaptation.js';
import { editProposalId, editProposalIdSchema, editRefusal, type AgentEditOutcome, type AgentEditReview, type AgentEdits } from './agent-edit.js';
import {
  agentContextSchema, agentInstructionsText, blockPinSchema, instructionsBoundary, requireRevisionFiles, resolveAgentContext,
  type AgentTurnContext, type BlockPin,
} from './agent-turn-context.js';
import { READ_TOOLS, type AgentToolActivity } from './agent-tool-evidence.js';
import {
  THREAD_LIMITS, createThreadStore, isThreadId, mergeToolActivity, resolveStateDir, workspaceId,
  type PersistenceState, type StoredContext, type StoredThreadRecord, type StoredTurn, type ThreadDestination, type ThreadReference, type ThreadStore,
} from './agent-store.js';
import { createPreferenceStore, selectPreferences, type PreferenceState, type PreferenceStore, type SelectedPreference } from './agent-preferences.js';

export type { ProjectAttachment } from './agent-project-context.js';
export type { AdaptationReview, AdaptationOutcome } from './agent-adaptation.js';
export type { AgentEditErrorCode, AgentEditOutcome, AgentEditReview } from './agent-edit.js';
export type { AgentContextRequest, AgentTurnContext } from './agent-turn-context.js';
export type { AgentToolActivity } from './agent-tool-evidence.js';
export type { PersistenceState, StoredThread, StoredTurn, ThreadDestination, ThreadReference, ThreadSummary } from './agent-store.js';
export type { Preference, PreferenceRejection, PreferenceState, SelectedPreference } from './agent-preferences.js';
export type { AgentCapabilities, Reason } from './agent-connection.js';
export type { InstructionRejection } from './agent-settings.js';

/** Key status as the browser sees it: never the key, at most its last four characters. */
export type KeyStatusView = {
  state: 'saved' | 'none' | 'unavailable';
  last4?: string;
  environment: boolean;
  /** Additive: a key file exists on disk (true whenever a key is saved). */
  present?: boolean;
  reason?: 'platform_unsupported' | 'insecure_permissions' | 'persistence_off' | 'storage_unwritable' | 'exposure_unverified' | 'exposure_risk' | 'inside_repository';
};
export type ConnectionView = { state: 'unchecked' | 'ready' | 'failed' | 'busy'; reason?: Reason; signInChecked?: boolean; checkedAt?: string };
export type AgentSettingsView = {
  adapterId: string;
  persistence: 'on' | 'off';
  settings: { model: string | null; mode: string | null; instructions: string | null };
  key: KeyStatusView;
  capabilities: AgentCapabilities | null;
  connection: ConnectionView;
};
export type ProbeResult = { ok: boolean; reason?: Reason; signInChecked: boolean; durationMs: number; capabilities?: AgentCapabilities; diagnostics: string };
export type DiagnosticsView = { diagnostics: string | null; checkedAt: string | null };

/**
 * Whether setup can prove sign-in (probe A1). Adapter 0.107.0 answers `session/new` with no key and no
 * sign-in, so a successful connect proves nothing about sign-in: `false` until the owner's probes show otherwise.
 */
export const SIGN_IN_CHECKED = false;

const API = '/api/agent/v1/sessions';
const SETTINGS_ROUTE = '/api/agent/v1/settings';
const KEY_ROUTE = '/api/agent/v1/settings/key';
const PREFERENCE_ROUTE = /^\/api\/agent\/v1\/preferences(?:\/([^/?#]+))?$/;
const PREFERENCE_REASONS = new Set(['empty', 'too_long', 'invalid_characters', 'selection_state', 'secret_like', 'limit']);
const MAX_SESSIONS = 4;
const CANCEL_GRACE = 3_000;
const REPLAY_LIMIT = 256;
const MAX_STREAM_QUEUE = 4 * 1024 * 1024;
const TURN_LIMIT = 1024;

const optionsSchema = z.object({
  catalogRoot: z.string().min(1),
  workspace: z.string().min(1),
  destination: destinationSchema.optional(),
  destinations: z.array(destinationSchema).max(8).optional(),
  port: z.number().int().min(0).max(65535).default(0),
  adapter: z.object({
    id: z.string().min(1).max(128),
    command: z.string().min(1),
    args: z.array(z.string()).optional(),
    env: z.record(z.string()).optional(),
    modeId: z.string().min(1).optional(),
  }).strict(),
  stateDir: z.string().min(1).optional(),
  persistence: z.enum(['on', 'off']).default('on'),
}).strict();

export type AgentHostOptions = {
  catalogRoot: string; workspace: string; port?: number; adapter: AgentAdapter; destination?: AgentDestination; destinations?: AgentDestination[];
  /** Per-user state directory for stored threads. Precedence: this option, then `BLOCKBASE_STATE_DIR`, then the platform default. */
  stateDir?: string;
  /** `off` stores nothing and creates no file. Defaults to `on`. */
  persistence?: 'on' | 'off';
};
type Agent = Awaited<ReturnType<typeof connectAgent>>;
type EventEnvelope = AgentEvent & { v: 1; sessionId: string; seq: number; turnId: string };
type TurnFinish = Extract<AgentEvent, { type: 'turn.finished' }>['payload'];
type Turn = {
  id: string; cancelTimer?: NodeJS.Timeout; cancelling: boolean; context?: AgentTurnContext;
  // Notes sent with this turn (count only is stored); a synthetic catalog context is never stored.
  preferenceCount?: number; syntheticContext?: boolean;
  // Accumulated for storage; bounded by the per-thread byte cap.
  clientTurnId: string; text: string; assistantText: string; tools: AgentToolActivity[]; size: number; truncated: boolean;
  // Set once `finish` starts, so no second finish runs and no event interleaves before `turn.finished`.
  finishing?: Promise<void>;
};
type Claim = object;
type Session = {
  id: string;
  token: string;
  threadId: string;
  claim: Claim;
  agent: Agent;
  active?: Turn;
  preparing?: boolean;
  proposal?: { bundleId: string; block: BlockPin; destinationId: string };
  attachment?: { id: string; destinationId: string; project: ProjectAttachment };
  review?: Awaited<ReturnType<typeof prepareAgentAdaptation>>;
  // `edits` is set only once the user has been sent the review of exactly these edits.
  edit?: { proposalId: string; block: BlockPin; edits?: AgentEdits };
  disconnected: boolean;
  events: EventEnvelope[];
  subscribers: Set<ServerResponse>;
  turns: Map<string, { id: string; signature: string }>;
  seq: number;
};

class HttpError extends Error {
  // `detail` carries only a fixed reason code (for example a preference rejection), never user text.
  constructor(readonly status: number, readonly code: string, readonly detail?: { reason: string }) { super(code); }
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readBody<T>(req: IncomingMessage, schema: z.ZodType<T>): Promise<T> {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new HttpError(415, 'json_required');
  }
  const chunks: Buffer[] = [];
  let length = 0;
  // Leaving the iterator early must preserve the socket long enough to send the 413.
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > 65_536) {
      req.resume();
      throw new HttpError(413, 'request_too_large');
    }
    chunks.push(chunk);
  }
  try {
    return schema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  } catch {
    throw new HttpError(400, 'invalid_request');
  }
}

function authorized(req: IncomingMessage, token: string) {
  const actual = Buffer.from(req.headers.authorization ?? '');
  const expected = Buffer.from(`Bearer ${token}`);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function writeEvent(res: ServerResponse, event: EventEnvelope) {
  if (res.writableLength >= MAX_STREAM_QUEUE) {
    res.destroy();
    return;
  }
  res.write(`id: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`);
}

function publish(session: Session, turn: Turn, event: AgentEvent) {
  const envelope: EventEnvelope = {
    ...event, v: 1, sessionId: session.id, turnId: turn.id, seq: ++session.seq,
  };
  session.events.push(envelope);
  if (session.events.length > REPLAY_LIMIT) session.events.shift();
  for (const res of session.subscribers) writeEvent(res, envelope);
}

/** True when one path equals, contains, or sits inside the other. */
function overlaps(a: string, b: string) {
  return a === b || a.startsWith(b + sep) || b.startsWith(a + sep);
}

/** The realpath of the nearest existing ancestor joined with the not-yet-existing remainder. */
async function settledPath(path: string): Promise<string> {
  const missing: string[] = [];
  let current = path;
  for (;;) {
    try {
      return join(await realpath(current), ...missing.reverse());
    } catch {
      const parent = dirname(current);
      if (parent === current) return path;
      missing.push(basename(current));
      current = parent;
    }
  }
}

// Note text never reaches a stored thread: the context is stored without `preferences` (the strict
// stored-context schema would refuse the whole turn otherwise), a synthetic context is dropped, and
// only the number of notes used is kept.
function storedTurn(turn: Turn, reason: TurnFinish['reason']): StoredTurn {
  let context: StoredContext | undefined;
  if (turn.context && !turn.syntheticContext) {
    // Instructions are dropped too: they never reach a stored thread.
    const { preferences: _notes, instructions: _instructions, ...kept } = turn.context;
    context = kept;
  }
  return {
    id: turn.id, clientTurnId: turn.clientTurnId, text: turn.text,
    ...(context && { context }),
    assistantText: turn.assistantText, tools: turn.tools, reason,
    ...(turn.preferenceCount && { preferenceCount: turn.preferenceCount }),
  };
}

export type AgentBrowserSurface = (req: IncomingMessage, res: ServerResponse, startupToken: string) => boolean;

export async function startAgentHost(input: AgentHostOptions, browserSurface?: AgentBrowserSurface) {
  const {
    adapter, port, catalogRoot, workspace, destination: requestedDestination, destinations: requestedDestinations, stateDir, persistence,
  } = optionsSchema.parse(input);
  const [catalog, cwd] = await Promise.all([realpath(catalogRoot), realpath(workspace)]);
  const configured = requestedDestinations ?? (requestedDestination ? [requestedDestination] : []);
  const resolved = await Promise.all(configured.map(resolveDestination));
  const destinations = new Map(resolved.map((destination) => [destination.id, destination]));
  if (destinations.size !== resolved.length || resolved.some((destination) => [catalog, cwd].some((root) => overlaps(root, destination.path)))) {
    throw new AgentAdaptationError('unsafe_destination');
  }

  // Thread store: none when persistence is off. An explicit directory overlapping the catalog root,
  // the workspace or a destination is a configuration error; a derived one turns persistence off.
  let store: ThreadStore | undefined;
  // Design preferences live beside the threads and exist exactly when the thread store does.
  let preferences: PreferenceStore | undefined;
  // Settings and instructions exist exactly when the thread store does (D5).
  let settingsStore: SettingsStore | undefined;
  let stateDirectory: string | undefined;
  // The saved key (C3). The development override is read once, here, from the host's own environment (D13).
  let keyStore: KeyStore | undefined;
  const keyStorageEnabled = keyStorageFromEnvironment(process.env);
  if (persistence === 'on') {
    const location = resolveStateDir({ stateDir, env: process.env, platform: process.platform, home: homedir() });
    const settled = await settledPath(location.path);
    const unsafe = [catalog, cwd, ...resolved.map((destination) => destination.path)].some((root) => overlaps(settled, root));
    if (unsafe && location.source === 'option') throw new AgentAdaptationError('unsafe_state_dir');
    if (!unsafe) {
      store = createThreadStore({ stateDir: location.path, workspaceId: workspaceId(cwd) });
      preferences = createPreferenceStore({ stateDir: location.path, workspaceId: workspaceId(cwd) });
      settingsStore = createSettingsStore({ stateDir: location.path, workspaceId: workspaceId(cwd) });
      stateDirectory = location.path;
      keyStore = createKeyStore({ stateDir: location.path, adapterId: adapter.id, keyStorageEnabled });
      await keyStore.sweep().catch(() => undefined);
    }
  }
  // Every saved key value this process has read or written, for exact-match redaction in diagnostics.
  const knownKeys = new Set<string>();
  // The saved key of the latest start, so the diagnostics list `ANTHROPIC_API_KEY` among the names (never the value).
  let keyInUse: string | undefined;
  // In-memory only (D1): filled after every successful connect or probe; unknown after a restart.
  let capabilityCache: AgentCapabilities | null = null;
  let connection: ConnectionView = { state: 'unchecked' };
  let lastDiagnostics: { diagnostics: string; checkedAt: string } | null = null;
  let probing = false;
  const pendingWrites = new Set<Promise<void>>();
  // Thread ids held by a live session, a setup still connecting, or a delete in flight.
  const claimedThreads = new Map<string, Claim>();
  const persistenceState = async (): Promise<PersistenceState> => store ? store.status() : 'off';
  // Preferences are `on` or `off` only; the thread cap never switches them off.
  const preferenceState = async (): Promise<PreferenceState> => preferences ? preferences.status() : 'off';
  const settleWrites = () => Promise.all(pendingWrites);
  const release = (threadId: string, claim: Claim) => {
    if (claimedThreads.get(threadId) === claim) claimedThreads.delete(threadId);
  };

  let destinationBusy = false;
  const token = randomBytes(32).toString('base64url');
  const sessions = new Map<string, Session>();
  const lifetime = new AbortController();
  let authority = '';
  const setups = new Set<Promise<void>>();

  // The single persistence point. The turn stays active (and closing) until its write settles, so
  // no new turn starts and no event interleaves; a store failure never fails the turn.
  function finish(session: Session, turn: Turn, payload: TurnFinish): Promise<void> {
    if (session.active !== turn) return Promise.resolve();
    if (turn.finishing) return turn.finishing;
    clearTimeout(turn.cancelTimer);
    const write = (store ? store.appendTurn(session.threadId, storedTurn(turn, payload.reason), { adapterId: adapter.id }) : Promise.resolve())
      .then(() => undefined, () => undefined);
    pendingWrites.add(write);
    void write.then(() => pendingWrites.delete(write));
    turn.finishing = write.then(() => {
      session.active = undefined;
      if (payload.reason !== 'completed') {
        session.proposal = undefined;
        session.review = undefined;
        session.edit = undefined;
      }
      publish(session, turn, { type: 'turn.finished', payload });
    });
    return turn.finishing;
  }

  function record(turn: Turn, event: AgentEvent) {
    if (turn.truncated) return;
    const addition = event.type === 'message.delta' ? Buffer.byteLength(event.payload.text)
      : event.type.startsWith('tool.') ? Buffer.byteLength(JSON.stringify(event.payload)) : 0;
    if (!addition) return;
    // Stop accumulating once the turn could no longer fit in a thread file (the store refuses it anyway).
    if (turn.size + addition > THREAD_LIMITS.bytes) {
      turn.truncated = true;
      return;
    }
    turn.size += addition;
    if (event.type === 'message.delta') turn.assistantText += event.payload.text;
    else if (event.type !== 'turn.context' && event.type !== 'turn.finished') turn.tools = mergeToolActivity(turn.tools, event.payload);
  }

  const settingsState = async (): Promise<'on' | 'off'> => settingsStore ? settingsStore.status() : 'off';

  const keyFilePresent = () => Boolean(stateDirectory && existsSync(join(stateDirectory, CREDENTIALS_FILE)));

  /** The key status for the browser: last four only, never the value. */
  async function keyStatus(): Promise<KeyStatusView> {
    const environment = Boolean(buildAdapterEnv(process.env, adapter.env, undefined).ANTHROPIC_API_KEY);
    if (process.platform === 'win32') return { state: 'unavailable', reason: 'platform_unsupported', environment, present: keyFilePresent() };
    if (!keyStore || await settingsState() === 'off') return { state: 'unavailable', reason: 'persistence_off', environment, present: keyFilePresent() };
    return { ...(await keyStore.status()), environment };
  }

  /** Saved model and mode for the next adapter start; a read error means defaults. */
  async function savedConnectOptions(): Promise<ConnectOptions> {
    const saved: AdapterSettings = settingsStore ? await settingsStore.read(adapter.id).catch(() => ({})) : {};
    const apiKey = await keyStore?.read().catch(() => undefined);
    if (apiKey) knownKeys.add(apiKey);
    keyInUse = apiKey;
    return { ...(apiKey && { apiKey }), ...(saved.model && { modelId: saved.model }), ...(saved.mode && { modeId: saved.mode }) };
  }

  function capabilitySummary(capabilities: AgentCapabilities | null | undefined) {
    if (!capabilities) return 'unknown';
    const models = capabilities.models ? `${capabilities.models.options.length} models (current ${capabilities.models.current ?? 'unknown'})` : 'no model option';
    return `${models}; modes: ${capabilities.modes.map(({ id }) => id).join(', ') || 'none offered'}`;
  }

  /** Builds and keeps the redacted diagnostics block for one attempt (real connect or probe). */
  function recordDiagnostics(input: { outcome: 'ready' | 'failed'; reason?: Reason; stderr: string; apiKey?: string; protocolVersion?: number; adapterVersion?: string; capabilities?: AgentCapabilities | null }) {
    const environment = buildAdapterEnv(process.env, adapter.env, input.apiKey ?? keyInUse);
    const diagnostics = buildDiagnostics({
      command: adapter.command, args: adapter.args ?? [], envNames: Object.keys(environment),
      adapterVersion: input.adapterVersion, protocolVersion: input.protocolVersion, capabilities: capabilitySummary(input.capabilities),
      reason: input.reason, outcome: input.outcome, stderr: input.stderr,
    }, {
      // The merged environment already holds the inherited ANTHROPIC_API_KEY; every secret-named value is removed.
      secrets: [input.apiKey, ...knownKeys, ...Object.values(adapter.env ?? {}), ...secretEnvironmentValues(environment)],
      home: homedir(), stateDir: stateDirectory, workspace: cwd,
    });
    lastDiagnostics = { diagnostics, checkedAt: new Date().toISOString() };
    return diagnostics;
  }

  function failureOf(error: unknown) {
    const reason = classifyFailure(error);
    const stderr = error instanceof AgentSetupError || error instanceof UnsupportedCapability ? error.stderr : '';
    return { reason, stderr };
  }

  async function settingsBody(): Promise<AgentSettingsView> {
    const persistence = await settingsState();
    const saved: AdapterSettings = settingsStore ? await settingsStore.read(adapter.id).catch(() => ({})) : {};
    // With the store off the turn path sends no instructions, so the view and badge must not show any.
    const instructions = settingsStore && persistence === 'on' ? await settingsStore.readInstructions().catch(() => null) : null;
    return {
      adapterId: adapter.id,
      persistence,
      settings: {
        model: saved.model ?? null,
        mode: saved.mode ?? null,
        instructions,
      },
      key: await keyStatus(),
      capabilities: capabilityCache,
      connection: probing ? { state: 'busy' } : connection,
    };
  }

  const nullable = (schema: z.ZodTypeAny) => schema.nullable().optional();
  const patchSchema = z.object({
    model: nullable(z.string().min(1).max(200)),
    mode: nullable(z.string().min(1).max(64)),
    instructions: nullable(z.string().max(32_768)),
  }).strict().refine((body) => Object.keys(body).length > 0);

  async function settingsRoute(req: IncomingMessage, res: ServerResponse, key: boolean) {
    if (!authorized(req, token)) throw new HttpError(401, 'unauthorized');
    const method = req.method ?? '';
    if (key) {
      if (method === 'PUT') {
        const body = await readBody(req, z.object({ key: z.string().max(4096) }).strict()) as { key: string };
        const status = await keyStatus();
        if (!keyStore || (status.state === 'unavailable' && status.reason !== 'insecure_permissions')) {
          throw new HttpError(503, 'key_storage_unavailable', { reason: status.reason ?? 'persistence_off' });
        }
        const result = await keyStore.save(body.key);
        if (!result.ok && 'rejected' in result) throw new HttpError(422, 'key_rejected', { reason: result.rejected });
        if (!result.ok) throw new HttpError(503, 'key_storage_unavailable', { reason: result.unavailable });
        knownKeys.add(body.key.trim());
        send(res, 200, { key: { state: 'saved', last4: result.last4 } });
        return;
      }
      if (method === 'DELETE') {
        // Only the store removes keys: it drops this adapter's entry (the file goes when empty) and checks the result.
        if (keyStore) {
          try {
            await keyStore.remove();
          } catch {
            throw new HttpError(503, 'key_storage_unavailable', { reason: 'storage_unwritable' });
          }
        }
        res.writeHead(204, { 'Cache-Control': 'no-store' }).end();
        return;
      }
      throw new HttpError(404, 'unknown_route');
    }
    if (method === 'GET') {
      send(res, 200, await settingsBody());
      return;
    }
    if (method === 'PATCH') {
      const body = await readBody(req, patchSchema) as { model?: string | null; mode?: string | null; instructions?: string | null };
      if (!settingsStore || await settingsState() === 'off') throw new HttpError(503, 'persistence_off');
      const rejected = (reason: string): never => { throw new HttpError(422, 'settings_rejected', { reason }); };
      if (typeof body.model === 'string' && capabilityCache?.models && !capabilityCache.models.options.some(({ id }) => id === body.model)) rejected('unknown_model');
      if (typeof body.mode === 'string' && (!isAllowedMode(body.mode) || (capabilityCache && !capabilityCache.modes.some(({ id }) => id === body.mode)))) rejected('mode_not_offered');
      if (typeof body.instructions === 'string') {
        const valid = validateInstructionText(body.instructions);
        if (!valid.ok) rejected(valid.reason);
      }
      if (body.model !== undefined || body.mode !== undefined) {
        const patch = {
          ...(body.model !== undefined && { model: body.model }),
          ...(body.mode !== undefined && { mode: body.mode as (typeof ALLOWED_MODES)[number] | null }),
        };
        const result = await settingsStore.update(adapter.id, patch);
        if (!result.ok) throw new HttpError(503, 'persistence_off');
      }
      if (body.instructions !== undefined) {
        const result = body.instructions === null ? await settingsStore.clearInstructions() : await settingsStore.saveInstructions(body.instructions);
        if (!result.ok) {
          if (result.reason === 'off') throw new HttpError(503, 'persistence_off');
          rejected(result.reason);
        }
      }
      send(res, 200, await settingsBody());
      return;
    }
    if (method === 'DELETE') {
      if (!settingsStore || await settingsState() === 'off') throw new HttpError(503, 'persistence_off');
      const result = await settingsStore.reset(adapter.id);
      if (!result.ok) throw new HttpError(503, 'persistence_off');
      res.writeHead(204, { 'Cache-Control': 'no-store' }).end();
      return;
    }
    throw new HttpError(404, 'unknown_route');
  }

  // Test connection (D10, D11): one transient slot, never a thread, always 200 with the outcome as data.
  async function probeRoute(req: IncomingMessage, res: ServerResponse) {
    if (!authorized(req, token)) throw new HttpError(401, 'unauthorized');
    if (req.method !== 'POST') throw new HttpError(404, 'unknown_route');
    if (req.headers['content-length'] !== '0' && (req.headers['content-length'] !== undefined || req.headers['transfer-encoding'] !== undefined)) {
      await readBody(req, z.object({}).strict());
    }
    const started = Date.now();
    const answer = (result: Omit<ProbeResult, 'durationMs' | 'signInChecked' | 'diagnostics'> & { signInChecked?: boolean; diagnostics?: string }) => {
      if (res.destroyed) return;
      send(res, 200, { signInChecked: false, diagnostics: '', ...result, durationMs: Date.now() - started } satisfies ProbeResult);
    };
    if (lifetime.signal.aborted) return answer({ ok: false, reason: 'host_closing' });
    if (probing || [...sessions.values()].some((session) => session.active || session.preparing)) return answer({ ok: false, reason: 'busy' });
    if (sessions.size + setups.size >= MAX_SESSIONS) return answer({ ok: false, reason: 'session_limit' });
    probing = true;
    let done!: () => void;
    const slot = new Promise<void>((resolve) => { done = resolve; });
    setups.add(slot);
    const aborted = new AbortController();
    const onClose = () => aborted.abort();
    res.once('close', onClose);
    try {
      const options = { ...(await savedConnectOptions()), setupTimeoutMs: PROBE_SETUP_TIMEOUT };
      let agent: Agent | undefined;
      try {
        agent = await connectAgent(adapter, cwd, catalog, () => undefined, () => undefined,
          AbortSignal.any([lifetime.signal, aborted.signal]), resolved, options);
      } catch (error) {
        const { reason: classified, stderr } = failureOf(error);
        const reason: Reason = lifetime.signal.aborted ? 'host_closing' : classified;
        // A client that went away keeps the previous state and diagnostics; the answer is never read.
        if (aborted.signal.aborted && !lifetime.signal.aborted) return answer({ ok: false, reason });
        connection = { state: 'failed', reason, checkedAt: new Date().toISOString() };
        return answer({ ok: false, reason, diagnostics: recordDiagnostics({ outcome: 'failed', reason, stderr }) });
      }
      const capabilities = agent.capabilities;
      capabilityCache = capabilities;
      const diagnostics = recordDiagnostics({
        outcome: 'ready', stderr: agent.stderrTail(), protocolVersion: agent.protocolVersion, adapterVersion: agent.adapterVersion, capabilities,
      });
      await agent.stop(true);
      connection = { state: 'ready', signInChecked: SIGN_IN_CHECKED, checkedAt: new Date().toISOString() };
      return answer({ ok: true, signInChecked: SIGN_IN_CHECKED, ...(capabilities && { capabilities }), diagnostics });
    } finally {
      res.off('close', onClose);
      setups.delete(slot);
      probing = false;
      done();
    }
  }

  async function createSession(req: IncomingMessage, res: ServerResponse) {
    const { adapterId, threadId: requested } = await readBody(req, z.object({ adapterId: z.string(), threadId: z.string().uuid().optional() }).strict());
    if (adapterId !== adapter.id) throw new HttpError(422, 'unsupported_capability');
    if (lifetime.signal.aborted) throw new HttpError(503, 'host_closing');

    // Claim first, verify second: the check and the claim happen in one synchronous step.
    const threadId = requested ?? randomUUID();
    if (claimedThreads.has(threadId)) throw new HttpError(409, 'thread_in_use');
    const claim: Claim = {};
    claimedThreads.set(threadId, claim);
    let handedOff = false;
    let session: Session | undefined;
    const aborted = new AbortController();
    const onClose = () => aborted.abort();
    res.once('close', onClose);
    try {
      // One response for unknown, foreign and persistence-off threads, so no other workspace's thread is revealed.
      if (requested && !(store && isThreadId(requested) && await store.has(requested))) throw new HttpError(404, 'thread_not_found');
      if (lifetime.signal.aborted || aborted.signal.aborted) throw new HttpError(503, 'host_closing');
      // Saved model and mode are read at this moment; a change never touches a running session.
      const options = await savedConnectOptions();
      try {
        const agent = await connectAgent(adapter, cwd, catalog, (event) => {
          const active = session?.active;
          if (!session || !active || active.finishing) return;
          const context = active.context;
          if (event.type === 'tool.finished' && event.payload.result?.kind === 'adaptation'
              && context?.view === 'block' && context.destinationId && destinations.has(context.destinationId)) {
            session.proposal = { bundleId: event.payload.result.bundleId, block: context.block, destinationId: context.destinationId };
            session.review = undefined;
          }
          if (event.type === 'tool.finished' && event.payload.result?.kind === 'edit' && context?.view === 'block') {
            session.edit = { proposalId: event.payload.result.proposalId, block: context.block };
          }
          record(active, event);
          publish(session, active, event);
        }, () => {
          const current = session;
          if (!current) return;
          current.disconnected = true;
          const finishing = current.active ? finish(current, current.active, { reason: 'disconnected' }) : Promise.resolve();
          void finishing.then(async () => {
            for (const subscriber of current.subscribers) subscriber.end();
            await settleWrites();
            release(current.threadId, current.claim);
          });
        }, AbortSignal.any([lifetime.signal, aborted.signal]), resolved, options);
        if (lifetime.signal.aborted || aborted.signal.aborted || agent.disconnected()) {
          await agent.stop(false);
          throw new HttpError(502, 'adapter_unavailable', { reason: 'unknown' });
        }
        capabilityCache = agent.capabilities;
        connection = { state: 'ready', signInChecked: SIGN_IN_CHECKED, checkedAt: new Date().toISOString() };
        recordDiagnostics({
          outcome: 'ready', stderr: agent.stderrTail(), protocolVersion: agent.protocolVersion, adapterVersion: agent.adapterVersion, capabilities: agent.capabilities,
        });
        session = {
          id: randomUUID(), token: randomBytes(32).toString('base64url'), threadId, claim, agent, disconnected: false,
          events: [], subscribers: new Set(), turns: new Map(), seq: 0,
        };
        sessions.set(session.id, session);
        handedOff = true;
        const state = await persistenceState();
        send(res, 201, {
          sessionId: session.id, token: session.token,
          capabilities: { protocolVersion: 1, stream: true, cancel: true, readTools: READ_TOOLS },
          persistence: state,
          ...(state !== 'off' && { threadId }),
        });
      } catch (error) {
        if (error instanceof HttpError) throw error;
        // Adapter error text never reaches a response: only a fixed reason code (D12).
        const { reason, stderr } = failureOf(error);
        // A client abort is not an adapter failure: the previous state and diagnostics block stay.
        if (!(aborted.signal.aborted && !lifetime.signal.aborted)) {
          connection = { state: 'failed', reason, checkedAt: new Date().toISOString() };
          recordDiagnostics({ outcome: 'failed', reason, stderr });
        }
        if (error instanceof UnsupportedCapability) throw new HttpError(422, 'unsupported_capability', { reason });
        throw new HttpError(502, 'adapter_unavailable', { reason });
      }
    } finally {
      res.off('close', onClose);
      if (!handedOff) release(threadId, claim);
    }
  }

  async function closeSession(session: Session) {
    session.disconnected = true;
    if (session.active) await finish(session, session.active, { reason: 'disconnected' });
    for (const subscriber of session.subscribers) subscriber.end();
    await settleWrites();
    // Released before the adapter stop is awaited, so a quick reconnect does not meet 409.
    release(session.threadId, session.claim);
    await session.agent.stop(true);
    sessions.delete(session.id);
  }

  async function references(thread: StoredThreadRecord): Promise<ThreadReference[]> {
    const pairs = new Map<string, { componentId: string; revisionId: string }>();
    const add = (componentId: string, revisionId: string) => {
      const key = `${componentId}\n${revisionId}`;
      if (!pairs.has(key)) pairs.set(key, { componentId, revisionId });
    };
    for (const turn of thread.turns) {
      if (turn.context?.view === 'block') add(turn.context.block.componentId, turn.context.block.revisionId);
      for (const tool of turn.tools) {
        if (tool.result?.kind === 'search') for (const match of tool.result.matches) add(match.componentId, match.revisionId);
        if (tool.result?.kind === 'component') add(tool.result.match.componentId, tool.result.match.revisionId);
      }
    }
    return Promise.all([...pairs.values()].slice(0, 50).map(async ({ componentId, revisionId }): Promise<ThreadReference> => {
      try {
        const inspection = await inspectComponent(catalog, componentId, revisionId);
        if (inspection.revisionId !== revisionId) throw new IndexError('COMPONENT_NOT_FOUND', 'Revision mismatch.', { revision: revisionId });
        await requireRevisionFiles(inspection);
        return { componentId, revisionId, status: inspection.manifest.currentRevision === revisionId ? 'current' : 'stale' };
      } catch {
        return { componentId, revisionId, status: 'unavailable' };
      }
    }));
  }

  function storedDestinations(thread: StoredThreadRecord): ThreadDestination[] {
    const ids = new Set(thread.turns.flatMap((turn) => turn.context?.view === 'block' && turn.context.destinationId ? [turn.context.destinationId] : []));
    return [...ids].map((id) => ({ id, status: destinations.has(id) ? 'current' : 'unavailable' }));
  }

  async function threadRoute(req: IncomingMessage, res: ServerResponse, id: string | undefined) {
    if (!authorized(req, token)) throw new HttpError(401, 'unauthorized');
    if (id === undefined) {
      if (req.method !== 'GET') throw new HttpError(404, 'unknown_route');
      await settleWrites();
      const threads = store ? await store.list() : [];
      send(res, 200, { persistence: await persistenceState(), threads });
      return;
    }
    if (req.method === 'GET') {
      await settleWrites();
      const thread = store && isThreadId(id) ? await store.read(id) : null;
      if (!thread) throw new HttpError(404, 'thread_not_found');
      const { workspaceId: _workspace, ...visible } = thread;
      send(res, 200, { thread: visible, references: await references(thread), destinations: storedDestinations(thread) });
      return;
    }
    if (req.method === 'DELETE') {
      if (!store || !isThreadId(id)) throw new HttpError(404, 'thread_not_found');
      if (claimedThreads.has(id)) throw new HttpError(409, 'thread_in_use');
      const claim: Claim = {};
      claimedThreads.set(id, claim);
      try {
        await settleWrites();
        if (!(await store.delete(id))) throw new HttpError(404, 'thread_not_found');
      } finally {
        release(id, claim);
      }
      res.writeHead(204, { 'Cache-Control': 'no-store' }).end();
      return;
    }
    throw new HttpError(404, 'unknown_route');
  }

  async function preferenceRoute(req: IncomingMessage, res: ServerResponse, id: string | undefined) {
    if (!authorized(req, token)) throw new HttpError(401, 'unauthorized');
    const method = req.method ?? '';
    if (!(id === undefined ? ['GET', 'POST', 'DELETE'] : ['PATCH', 'DELETE']).includes(method)) throw new HttpError(404, 'unknown_route');
    const state = await preferenceState();
    if (method === 'GET') {
      send(res, 200, { persistence: state, items: state === 'on' && preferences ? await preferences.list() : [] });
      return;
    }
    if (state === 'off' || !preferences) throw new HttpError(503, 'persistence_off');
    const fail = (reason: string): never => {
      if (reason === 'off') throw new HttpError(503, 'persistence_off');
      if (reason === 'not_found') throw new HttpError(404, 'preference_not_found');
      if (PREFERENCE_REASONS.has(reason)) throw new HttpError(422, 'preference_rejected', { reason });
      throw new HttpError(500, 'internal_error');
    };
    const body = z.object({ text: z.string() }).strict();
    if (method === 'POST') {
      const result = await preferences.create((await readBody(req, body)).text);
      if (!result.ok) return fail(result.reason);
      send(res, 201, result.item);
      return;
    }
    if (method === 'PATCH') {
      const result = await preferences.update(id!, (await readBody(req, body)).text);
      if (!result.ok) return fail(result.reason);
      send(res, 200, result.item);
      return;
    }
    const result = id === undefined ? await preferences.reset() : await preferences.remove(id);
    if (!result.ok) return fail(result.reason);
    res.writeHead(204, { 'Cache-Control': 'no-store' }).end();
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    if (req.headers.host !== authority || (req.headers.origin !== undefined && req.headers.origin !== `http://${authority}`)) {
      throw new HttpError(403, 'untrusted_origin');
    }
    const path = req.url ?? '';
    if (req.method === 'GET' && browserSurface?.(req, res, token)) return;
    if (req.method === 'POST' && path === API) {
      if (!authorized(req, token)) throw new HttpError(401, 'unauthorized');
      if (sessions.size + setups.size >= MAX_SESSIONS) throw new HttpError(429, 'session_limit');
      const setup = createSession(req, res);
      setups.add(setup);
      try {
        return await setup;
      } finally {
        setups.delete(setup);
      }
    }
    // Thread routes are matched before the session routes, whose final check rejects any other path.
    const threadMatch = /^\/api\/agent\/v1\/threads(?:\/([^/?#]+))?$/.exec(path);
    if (threadMatch) return threadRoute(req, res, threadMatch[1]);
    const preferenceMatch = PREFERENCE_ROUTE.exec(path);
    if (preferenceMatch) return preferenceRoute(req, res, preferenceMatch[1]);
    if (path === SETTINGS_ROUTE || path === KEY_ROUTE) return settingsRoute(req, res, path === KEY_ROUTE);
    if (path === '/api/agent/v1/probe') return probeRoute(req, res);
    if (path === '/api/agent/v1/diagnostics') {
      if (!authorized(req, token)) throw new HttpError(401, 'unauthorized');
      if (req.method !== 'GET') throw new HttpError(404, 'unknown_route');
      send(res, 200, { diagnostics: lastDiagnostics?.diagnostics ?? null, checkedAt: lastDiagnostics?.checkedAt ?? null } satisfies DiagnosticsView);
      return;
    }
    const modelRoute = /^\/api\/agent\/v1\/sessions\/([a-f0-9-]+)\/model$/.exec(path);
    if (modelRoute && req.method === 'POST') {
      const session = sessions.get(modelRoute[1]);
      if (!session || !authorized(req, session.token)) throw new HttpError(401, 'unauthorized');
      const { modelId } = await readBody(req, z.object({ modelId: z.string().min(1).max(200) }).strict());
      if (session.disconnected) throw new HttpError(409, 'adapter_disconnected');
      if (session.active || session.preparing) throw new HttpError(409, 'turn_in_progress');
      // Held like the project-context route, so no turn can start during an in-flight switch.
      session.preparing = true;
      try {
        const current = await session.agent.setModel(modelId);
        send(res, 200, { model: { current } });
      } catch (error) {
        if (error instanceof ModelUnavailable) throw new HttpError(422, 'unsupported_capability');
        throw new HttpError(502, 'adapter_unavailable');
      } finally {
        session.preparing = false;
      }
      return;
    }
    const projectRoute = /^\/api\/agent\/v1\/sessions\/([a-f0-9-]+)\/project-context(?:\/([a-f0-9-]+))?$/.exec(path);
    if (projectRoute && (req.method === 'POST' || req.method === 'DELETE')) {
      const session = sessions.get(projectRoute[1]);
      if (!session || !authorized(req, session.token)) throw new HttpError(401, 'unauthorized');
      if (req.method === 'DELETE' && projectRoute[2]) {
        if (session.attachment?.id === projectRoute[2]) session.attachment = undefined;
        send(res, 200, { cleared: true });
        return;
      }
      if (req.method !== 'POST' || projectRoute[2]) throw new HttpError(404, 'unknown_route');
      const { destinationId } = await readBody(req, z.object({ destinationId: z.string().max(80) }).strict());
      const destination = destinations.get(destinationId);
      if (!destination) throw new HttpError(409, 'destination_changed');
      if (session.disconnected || session.active || session.preparing) throw new HttpError(409, 'turn_in_progress');
      session.preparing = true;
      session.attachment = undefined;
      try {
        const project = await prepareProjectAttachment(destination).catch(() => {
          throw new HttpError(409, 'project_context_unavailable');
        });
        if (res.destroyed || session.disconnected) return;
        session.attachment = { id: randomUUID(), destinationId, project };
        send(res, 200, session.attachment);
      } finally {
        session.preparing = false;
      }
      return;
    }
    const adaptationRoute = /^\/api\/agent\/v1\/sessions\/([a-f0-9-]+)\/adaptation\/(review|apply|cancel)$/.exec(path);
    if (req.method === 'POST' && adaptationRoute) {
      const session = sessions.get(adaptationRoute[1]);
      if (!session || !authorized(req, session.token)) throw new HttpError(401, 'unauthorized');
      const action = adaptationRoute[2];
      const { destinationId, block, reviewId } = await readBody(req, z.object({
        destinationId: z.string().min(1).max(80), block: blockPinSchema, reviewId: z.string().uuid().optional(),
      }).strict());
      const destination = destinations.get(destinationId);
      if (!destination) throw new HttpError(409, 'destination_changed');
      if (session.disconnected || session.active || session.preparing || destinationBusy) throw new HttpError(409, 'adaptation_busy');
      const proposal = session.proposal;
      if (!proposal || proposal.destinationId !== destinationId || proposal.block.componentId !== block.componentId || proposal.block.revisionId !== block.revisionId) {
        throw new HttpError(409, 'adaptation_stale');
      }
      if (action === 'cancel' || action === 'apply') {
        const approved = session.review;
        if (!approved || approved.review.id !== reviewId) throw new HttpError(409, 'adaptation_stale');
        session.review = undefined;
        if (action === 'cancel') {
          send(res, 200, { cancelled: true });
          return;
        }
        session.proposal = undefined;
        destinationBusy = true;
        try {
          send(res, 200, await applyAgentAdaptation(catalog, destination, approved));
        } catch (error) {
          if (error instanceof AgentAdaptationError) throw new HttpError(409, error.code);
          if (error instanceof Error && 'code' in error && ['ADAPT_STALE_REVISION', 'ADAPT_TARGET_CHANGED'].includes(String(error.code))) {
            throw new HttpError(409, 'adaptation_stale');
          }
          throw new HttpError(500, 'apply_failed_check_files');
        } finally {
          destinationBusy = false;
        }
        return;
      }
      destinationBusy = true;
      session.preparing = true;
      session.review = undefined;
      try {
        const prepared = await prepareAgentAdaptation(catalog, destination, block);
        if (session.disconnected || prepared.bundle.bundleId !== proposal.bundleId) throw new HttpError(409, 'adaptation_stale');
        session.review = prepared;
        send(res, 200, prepared.review);
      } catch (error) {
        if (error instanceof HttpError) throw error;
        throw new HttpError(409, error instanceof AgentAdaptationError ? error.code : 'adaptation_stale');
      } finally {
        session.preparing = false;
        destinationBusy = false;
      }
      return;
    }
    const editRoute = /^\/api\/agent\/v1\/sessions\/([a-f0-9-]+)\/edit\/(review|apply|cancel)$/.exec(path);
    if (req.method === 'POST' && editRoute) {
      const session = sessions.get(editRoute[1]);
      if (!session || !authorized(req, session.token)) throw new HttpError(401, 'unauthorized');
      const { proposalId } = await readBody(req, z.object({ proposalId: editProposalIdSchema }).strict());
      if (session.disconnected || session.active || session.preparing) throw new HttpError(409, 'edit_busy');
      const edit = session.edit;
      if (!edit || edit.proposalId !== proposalId) throw new HttpError(409, 'edit_unavailable');
      const input = { catalogRoot: catalog, ...edit.block };
      session.preparing = true;
      try {
        if (editRoute[2] === 'cancel') {
          session.edit = undefined;
          await session.agent.discardEdit();
          send(res, 200, { cancelled: true });
        } else if (editRoute[2] === 'apply') {
          if (!edit.edits) throw new HttpError(409, 'edit_unavailable');
          session.edit = undefined;
          try {
            send(res, 200, await applyComponentEdit({ ...input, edits: edit.edits }) satisfies AgentEditOutcome);
          } catch (error) {
            const refused = editRefusal(error);
            throw refused ? new HttpError(409, refused) : new HttpError(500, 'edit_failed_check_component');
          }
        } else {
          // The file is model output. Its id must match the host's own component and revision.
          const stored = await session.agent.readEdit();
          if (!stored || editProposalId(edit.block, stored.edits) !== proposalId) throw new HttpError(409, 'edit_unavailable');
          const prepared = await prepareComponentEdit({ ...input, edits: stored.edits }).catch((error: unknown) => {
            throw new HttpError(409, editRefusal(error) ?? 'edit_unavailable');
          });
          if (session.disconnected) throw new HttpError(409, 'edit_unavailable');
          edit.edits = stored.edits;
          send(res, 200, { ...prepared, proposalId } satisfies AgentEditReview);
        }
      } finally {
        session.preparing = false;
      }
      return;
    }
    const route = /^\/api\/agent\/v1\/sessions\/([a-f0-9-]+)(?:\/(events|turns)(?:\/([a-f0-9-]+)\/cancel)?)?$/.exec(path);
    if (!route) throw new HttpError(404, 'unknown_route');
    const [, id, action, turnId] = route;
    const session = sessions.get(id);
    if (!session || !authorized(req, session.token)) throw new HttpError(401, 'unauthorized');

    if (req.method === 'DELETE' && !action) {
      await closeSession(session);
      res.writeHead(204, { 'Cache-Control': 'no-store' }).end();
      return;
    }
    if (req.method === 'GET' && action === 'events' && !turnId) {
      const cursor = Number(req.headers['last-event-id'] ?? 0);
      if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor > session.seq) throw new HttpError(400, 'invalid_cursor');
      if (cursor < (session.events[0]?.seq ?? 1) - 1) throw new HttpError(409, 'replay_expired');
      if (session.subscribers.size >= 4) throw new HttpError(429, 'stream_limit');
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      res.flushHeaders();
      for (const event of session.events) {
        if (event.seq > cursor) writeEvent(res, event);
        if (res.destroyed) return;
      }
      if (session.disconnected) {
        res.end();
        return;
      }
      session.subscribers.add(res);
      res.once('close', () => session.subscribers.delete(res));
      return;
    }
    if (req.method === 'POST' && action === 'turns' && !turnId) {
      const { clientTurnId, text, context } = await readBody(req, z.object({
        clientTurnId: z.string().min(1).max(128), text: z.string().min(1).max(16_384), context: agentContextSchema.optional(),
      }).strict());
      const signature = JSON.stringify([text, context]);
      const prior = session.turns.get(clientTurnId);
      if (prior) {
        if (prior.signature !== signature) throw new HttpError(409, 'turn_id_conflict');
        send(res, 202, { turnId: prior.id });
        return;
      }
      if (session.disconnected) throw new HttpError(409, 'adapter_disconnected');
      if (session.active || session.preparing) throw new HttpError(409, 'turn_in_progress');
      if (session.turns.size >= TURN_LIMIT) throw new HttpError(429, 'turn_limit');
      session.preparing = true;
      let verified: AgentTurnContext | undefined;
      let selected: SelectedPreference[] = [];
      let syntheticContext = false;
      try {
        verified = context && await resolveAgentContext(catalog, context);
        if (verified?.view === 'block' && verified.destinationId) {
          const destination = destinations.get(verified.destinationId);
          if (!destination) throw new HttpError(409, 'destination_changed');
          verified.destinationLabel = destination.label;
        }
        if (context?.view === 'block' && context.projectAttachmentId) {
          const attachment = session.attachment;
          if (!attachment || attachment.id !== context.projectAttachmentId || attachment.destinationId !== context.destinationId) {
            throw new HttpError(409, 'project_context_expired');
          }
          verified!.project = attachment.project;
        }
        // Notes are read only while preferences are on; a read error sends no notes and never fails the turn.
        selected = preferences && await preferenceState() === 'on'
          ? await preferences.list().then((items) => selectPreferences(items), () => [])
          : [];
        if (selected.length) {
          if (!verified) {
            verified = { view: 'catalog' };
            syntheticContext = true;
          }
          verified.preferences = selected;
        }
        // Instructions are read only while settings are on; the store re-validates them, and a read
        // error sends none and never fails the turn.
        const instructions = settingsStore && await settingsState() === 'on'
          ? await settingsStore.readInstructions().catch(() => null)
          : null;
        if (instructions && validateInstructionText(instructions).ok) {
          if (!verified) {
            verified = { view: 'catalog' };
            syntheticContext = true;
          }
          verified.instructions = instructions;
        }
        if (session.disconnected) throw new HttpError(409, 'adapter_disconnected');
        await session.agent.prepareContext(verified);
        if (session.disconnected) throw new HttpError(409, 'adapter_disconnected');
      } catch (error) {
        if (context?.view === 'block' && error instanceof IndexError) {
          throw new HttpError(409, 'selected_revision_unavailable');
        }
        throw error;
      } finally {
        session.preparing = false;
      }
      session.attachment = undefined;
      session.proposal = undefined;
      session.review = undefined;
      session.edit = undefined;
      const turn: Turn = {
        id: randomUUID(), cancelling: false, context: verified,
        ...(selected.length && { preferenceCount: selected.length }), ...(syntheticContext && { syntheticContext }),
        clientTurnId, text, assistantText: '', tools: [], size: Buffer.byteLength(text) + Buffer.byteLength(JSON.stringify(verified ?? null)), truncated: false,
      };
      session.active = turn;
      session.turns.set(clientTurnId, { id: turn.id, signature });
      send(res, 202, { turnId: turn.id });
      if (verified) {
        // The event never carries the instructions text (D9).
        const { instructions: _instructions, ...visible } = verified;
        publish(session, turn, { type: 'turn.context', payload: visible as AgentTurnContext });
      }
      const instructionsBlock = agentInstructionsText(verified, instructionsBoundary(verified?.instructions ?? ''));
      void session.agent.prompt(text, verified, instructionsBlock).then(({ stopReason }) => {
        void finish(session, turn, { reason: stopReason === 'cancelled' ? 'cancelled' : 'completed', stopReason });
      }, () => {
        if (!session.disconnected && !session.agent.disconnected()) void finish(session, turn, { reason: 'failed' });
      });
      return;
    }
    if (req.method === 'POST' && action === 'turns' && turnId) {
      const turn = session.active;
      if (turn?.id === turnId && !turn.cancelling) {
        turn.cancelling = true;
        const stop = () => {
          if (session.active !== turn || turn.finishing) return;
          session.disconnected = true;
          void finish(session, turn, { reason: 'cancelled' }).then(() => {
            for (const subscriber of session.subscribers) subscriber.end();
          });
          void session.agent.stop(false).catch(() => undefined);
        };
        turn.cancelTimer = setTimeout(stop, CANCEL_GRACE);
        void session.agent.cancel().catch(stop);
      } else if (turn?.id !== turnId && ![...session.turns.values()].some((prior) => prior.id === turnId)) {
        throw new HttpError(404, 'unknown_turn');
      }
      send(res, 202, { turnId });
      return;
    }
    throw new HttpError(404, 'unknown_route');
  }

  const server = createServer({ requestTimeout: 15_000 }, (req, res) => {
    void handle(req, res).catch((error: unknown) => {
      if (!res.destroyed && !res.headersSent) {
        send(res, error instanceof HttpError ? error.status : 500, {
          error: error instanceof HttpError ? { code: error.code, ...error.detail } : { code: 'internal_error' },
        });
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      authority = `127.0.0.1:${(server.address() as AddressInfo).port}`;
      server.off('error', reject);
      resolve();
    });
  });
  let closing: Promise<void> | undefined;
  return {
    url: `http://${authority}`,
    token,
    close() {
      closing ??= (async () => {
        lifetime.abort();
        const stopped = new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
        const closed = [...sessions.values()].map(closeSession);
        server.closeAllConnections();
        await Promise.all([stopped, Promise.allSettled(setups), ...closed]);
        await settleWrites();
      })();
      return closing;
    },
  };
}
