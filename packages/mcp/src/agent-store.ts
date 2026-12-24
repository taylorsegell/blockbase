import { createHash, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { access, chmod, mkdir, open, readdir, readFile, rename, rm, stat, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, posix, resolve, win32 } from 'node:path';
import { z } from 'zod';
import type { ProjectAttachment } from './agent-project-context.js';
import type { AgentToolActivity } from './agent-tool-evidence.js';
import type { AgentTurnContext } from './agent-turn-context.js';

export const THREAD_LIMITS = { threads: 100, turns: 200, bytes: 1024 * 1024 } as const;
export type ThreadLimits = { threads: number; turns: number; bytes: number };
export type PersistenceState = 'on' | 'off' | 'full';

const THREAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const THREAD_FILE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json$/;
const WORKSPACE_ID = /^[a-f0-9]{32}$/;
const revisionSchema = z.string().regex(/^sha256:[a-f0-9]{64}$/);

export function isThreadId(value: string) {
  return THREAD_ID.test(value);
}

/** Workspace identity: the first 32 hex characters of the sha256 of the workspace realpath. */
export function workspaceId(realWorkspacePath: string) {
  return createHash('sha256').update(realWorkspacePath).digest('hex').slice(0, 32);
}

type StateDirInput = { env: NodeJS.ProcessEnv | Record<string, string | undefined>; platform: NodeJS.Platform | string; home: string };

/** The per-user state directory: `BLOCKBASE_STATE_DIR`, else the platform default (never under the catalog root). */
export function defaultStateDir({ env, platform, home }: StateDirInput) {
  const override = env.BLOCKBASE_STATE_DIR;
  if (override) return resolve(override);
  if (platform === 'darwin') return posix.join(home, 'Library', 'Application Support', 'Blockbase', 'state');
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA;
    return local && win32.isAbsolute(local)
      ? win32.join(local, 'Blockbase', 'state')
      : win32.join(home, 'AppData', 'Local', 'Blockbase', 'state');
  }
  const xdg = env.XDG_STATE_HOME;
  return xdg && posix.isAbsolute(xdg) ? posix.join(xdg, 'blockbase') : posix.join(home, '.local', 'state', 'blockbase');
}

/** Precedence: explicit option, then `BLOCKBASE_STATE_DIR`, then the platform default. */
export function resolveStateDir(input: StateDirInput & { stateDir?: string }): { path: string; source: 'option' | 'env' | 'default' } {
  if (input.stateDir) return { path: resolve(input.stateDir), source: 'option' };
  if (input.env.BLOCKBASE_STATE_DIR) return { path: resolve(input.env.BLOCKBASE_STATE_DIR), source: 'env' };
  return { path: defaultStateDir(input), source: 'default' };
}

// Stored-record schemas. Every object is strict so unknown keys (for example note text in a later
// phase) make a record invalid. Bounds come from the code that produces each value.
const viewDetailsSchema = z.object({
  theme: z.string().min(1).max(80),
  collectionId: z.string().min(1).max(160).optional(),
  preview: z.enum(['component', 'demo']).optional(),
}).strict();

const pathString = z.string().min(1).max(140);
const projectSchema = z.object({
  framework: z.object({ name: z.string().min(1).max(40), version: z.string().min(1).max(40).optional(), source: pathString }).strict().optional(),
  conventions: z.object({
    filenameCase: z.string().max(40),
    componentDirectory: pathString.optional(),
    importAlias: z.string().max(40).optional(),
    sources: z.array(pathString).max(4),
  }).strict(),
  tokens: z.array(z.object({
    name: z.string().min(1).max(100), value: z.string().min(1).max(100), source: pathString, line: z.number().int().positive(),
  }).strict()).max(20),
}).strict();

const blockPin = z.object({ componentId: z.string().min(1).max(160), revisionId: revisionSchema }).strict();

export const storedContextSchema = z.discriminatedUnion('view', [
  z.object({
    view: z.literal('block'),
    block: blockPin,
    destinationId: z.string().min(1).max(80).optional(),
    details: viewDetailsSchema.optional(),
    displayName: z.string().min(1).max(160).optional(),
    workspace: z.literal('configured').optional(),
    destinationLabel: z.string().min(1).max(120).optional(),
    project: projectSchema.optional(),
  }).strict(),
  z.object({
    view: z.enum(['catalog', 'collection', 'collections']),
    details: viewDetailsSchema.optional(),
    workspace: z.literal('configured').optional(),
  }).strict(),
]);

const reference = z.object({ componentId: z.string().min(1).max(160), revisionId: revisionSchema, displayName: z.string().max(160) }).strict();
export const storedToolSchema = z.object({
  toolCallId: z.string().min(1).max(256),
  title: z.enum(['search_components', 'get_component', 'get_component_package', 'inspect_project', 'prepare_adaptation', 'propose_component_edit', 'unsupported']).optional(),
  status: z.string().max(80).optional(),
  input: z.union([
    z.object({ query: z.string().max(240) }).strict(),
    z.object({ id: z.string().max(160), revision: revisionSchema.optional() }).strict(),
  ]).optional(),
  result: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('search'), matches: z.array(reference).max(5), total: z.number().int().nonnegative() }).strict(),
    z.object({ kind: z.literal('component'), match: reference, category: z.string().max(80), framework: z.string().max(40), current: z.boolean() }).strict(),
    z.object({ kind: z.literal('adaptation'), bundleId: z.string().regex(/^bundle_[a-f0-9]{16}$/) }).strict(),
    z.object({ kind: z.literal('edit'), proposalId: z.string().regex(/^edit_[a-f0-9]{16}$/), fileCount: z.number().int().positive() }).strict(),
    z.object({ kind: z.literal('error'), message: z.string().max(200) }).strict(),
  ]).optional(),
}).strict();

const storedTurnSchema = z.object({
  id: z.string().min(1).max(128),
  clientTurnId: z.string().min(1).max(128),
  text: z.string().max(16_384),
  context: storedContextSchema.optional(),
  assistantText: z.string(),
  tools: z.array(storedToolSchema),
  reason: z.enum(['completed', 'cancelled', 'failed', 'disconnected']),
  preferenceCount: z.number().int().min(0).max(5).optional(),
}).strict();

const storedThreadSchema = z.object({
  v: z.literal(1),
  id: z.string().regex(THREAD_ID),
  workspaceId: z.string().regex(WORKSPACE_ID),
  adapterId: z.string().min(1).max(128),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  title: z.string().max(80),
  turns: z.array(storedTurnSchema),
}).strict();

export type StoredContext = z.infer<typeof storedContextSchema>;
export type StoredTool = z.infer<typeof storedToolSchema>;
export type StoredTurn = z.infer<typeof storedTurnSchema>;
export type StoredThreadRecord = z.infer<typeof storedThreadSchema>;
/** A stored thread as the host returns it: the record without its workspace id. */
export type StoredThread = Omit<StoredThreadRecord, 'workspaceId'>;
export type ThreadSummary = { id: string; title: string; createdAt: string; updatedAt: string; turnCount: number };
export type ThreadReference = { componentId: string; revisionId: string; status: 'current' | 'stale' | 'unavailable' };
export type ThreadDestination = { id: string; status: 'current' | 'unavailable' };

// Compile-time checks: every value the host produces must be storable, and the stored shapes must
// stay assignable to the exported runtime types.
type Assignable<From, To> = [From] extends [To] ? true : false;
const projectFits: Assignable<ProjectAttachment, z.infer<typeof projectSchema>> & Assignable<z.infer<typeof projectSchema>, ProjectAttachment> = true;
const toolFits: Assignable<AgentToolActivity, StoredTool> & Assignable<StoredTool, AgentToolActivity> = true;
const contextFits: Assignable<AgentTurnContext, StoredContext> = true;
void projectFits; void toolFits; void contextFits;

/** Merges one tool event into a turn's tool list; later events overwrite earlier fields, as the panel does. */
export function mergeToolActivity(tools: AgentToolActivity[], update: AgentToolActivity): AgentToolActivity[] {
  const defined = Object.fromEntries(Object.entries(update).filter(([, value]) => value !== undefined)) as AgentToolActivity;
  return tools.some((tool) => tool.toolCallId === update.toolCallId)
    ? tools.map((tool) => tool.toolCallId === update.toolCallId ? { ...tool, ...defined } : tool)
    : [...tools, defined];
}

type WriteResult = { ok: true } | { ok: false; reason: 'full' | 'off' | 'not_found' | 'invalid_id' | 'exists' };

/** True for a workspace id: 32 lowercase hexadecimal characters. */
export function isWorkspaceId(value: string) {
  return WORKSPACE_ID.test(value);
}

/** One in-process queue so two writes can never interleave. */
export function createWriteQueue() {
  let queue: Promise<unknown> = Promise.resolve();
  return function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = queue.then(task, task);
    queue = next.catch(() => undefined);
    return next;
  };
}

/** True when `path` is a writable directory or the nearest existing ancestor is. Creates nothing. */
export async function isWritableDirectory(path: string) {
  let current = path;
  for (;;) {
    try {
      const info = await stat(current);
      if (!info.isDirectory()) return false;
      await access(current, constants.W_OK | constants.X_OK);
      return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT') return false;
      const parent = dirname(current);
      if (parent === current) return false;
      current = parent;
    }
  }
}

/** Creates the last directory of the chain (and its parents) and sets mode 0700 on every entry. */
export async function ensureDirectories(chain: string[]) {
  const last = chain.at(-1);
  if (!last) return;
  await mkdir(last, { recursive: true, mode: 0o700 });
  // mkdir honors the umask, so set the modes explicitly.
  for (const path of chain) await chmod(path, 0o700);
}

/** Atomic write: a temp file (mode 0600) in the same directory, synced, then renamed over the target. */
export async function writeFileAtomic(directory: string, file: string, body: string) {
  const temp = join(directory, `.${basename(file)}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    const handle = await open(temp, 'wx', 0o600);
    try {
      await handle.writeFile(body);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await chmod(temp, 0o600);
    await rename(temp, file);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}

export function createThreadStore({ stateDir, workspaceId: workspace, limits = THREAD_LIMITS }: { stateDir: string; workspaceId: string; limits?: ThreadLimits }) {
  if (!isWorkspaceId(workspace)) throw new Error('Invalid workspace id');
  if (!isAbsolute(stateDir)) throw new Error('The state directory must be absolute');
  const threadsDir = join(stateDir, 'threads');
  const directory = join(threadsDir, workspace);
  let failed = false;
  let refused = false;
  const enqueue = createWriteQueue();
  let lastStamp = 0;

  function stamp() {
    lastStamp = Math.max(Date.now(), lastStamp + 1);
    return new Date(lastStamp).toISOString();
  }

  const fileFor = (id: string) => join(directory, `${id}.json`);
  const writable = () => isWritableDirectory(directory);

  async function threadIds() {
    try {
      return (await readdir(directory)).flatMap((name) => THREAD_FILE.exec(name)?.[1] ?? []);
    } catch {
      return [];
    }
  }

  async function load(id: string): Promise<StoredThreadRecord | null> {
    if (!isThreadId(id)) return null;
    try {
      const file = fileFor(id);
      if ((await stat(file)).size > limits.bytes) return null;
      const parsed = storedThreadSchema.safeParse(JSON.parse(await readFile(file, 'utf8')));
      if (!parsed.success || parsed.data.id !== id || parsed.data.workspaceId !== workspace) return null;
      return parsed.data;
    } catch {
      return null;
    }
  }

  async function exists(id: string) {
    try {
      return (await stat(fileFor(id))).isFile();
    } catch {
      return false;
    }
  }

  // Atomic write: a temp file in the same directory, then rename. Returns false when over the byte cap.
  async function save(record: StoredThreadRecord) {
    const body = JSON.stringify(record);
    if (Buffer.byteLength(body) > limits.bytes) return false;
    await ensureDirectories([stateDir, threadsDir, directory]);
    await writeFileAtomic(directory, fileFor(record.id), body);
    return true;
  }

  async function guarded(task: () => Promise<WriteResult>): Promise<WriteResult> {
    if (failed || !(await writable())) return { ok: false, reason: 'off' };
    try {
      return await task();
    } catch {
      failed = true;
      return { ok: false, reason: 'off' };
    }
  }

  function refuse(): WriteResult {
    refused = true;
    return { ok: false, reason: 'full' };
  }

  async function createRecord(meta: { id: string; adapterId: string; title?: string }, turns: StoredTurn[]): Promise<WriteResult> {
    if ((await threadIds()).length >= limits.threads) return refuse();
    const now = stamp();
    const record: StoredThreadRecord = {
      v: 1, id: meta.id, workspaceId: workspace, adapterId: meta.adapterId, createdAt: now, updatedAt: now,
      title: (meta.title ?? turns[0]?.text ?? '').slice(0, 80), turns,
    };
    if (!storedThreadSchema.safeParse(record).success) return { ok: false, reason: 'off' };
    return await save(record) ? { ok: true } : refuse();
  }

  return {
    stateDir,
    workspaceId: workspace,
    /** `off` when the directory is unwritable or a write failed; `full` when a cap refused a write or the thread cap is reached. Creates nothing. */
    async status(): Promise<PersistenceState> {
      if (failed || !(await writable())) return 'off';
      if (refused || (await threadIds()).length >= limits.threads) return 'full';
      return 'on';
    },
    async list(): Promise<ThreadSummary[]> {
      const records = await Promise.all((await threadIds()).map(load));
      return records.flatMap((record) => record ? [{
        id: record.id, title: record.title, createdAt: record.createdAt, updatedAt: record.updatedAt, turnCount: record.turns.length,
      }] : []).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
    },
    read: load,
    async has(id: string) {
      return isThreadId(id) && exists(id);
    },
    create(meta: { id: string; adapterId: string; title?: string }): Promise<WriteResult> {
      if (!isThreadId(meta.id)) return Promise.resolve({ ok: false, reason: 'invalid_id' });
      return enqueue(() => guarded(async () => {
        if (await exists(meta.id)) return { ok: false, reason: 'exists' };
        return createRecord(meta, []);
      }));
    },
    /** Appends one turn. With `meta`, a missing thread is created with this turn in the same queued step. */
    appendTurn(id: string, turn: StoredTurn, meta?: { adapterId: string }): Promise<WriteResult> {
      if (!isThreadId(id)) return Promise.resolve({ ok: false, reason: 'invalid_id' });
      return enqueue(() => guarded(async () => {
        if (!storedTurnSchema.safeParse(turn).success) return { ok: false, reason: 'off' };
        if (!(await exists(id))) {
          if (!meta) return { ok: false, reason: 'not_found' };
          return createRecord({ id, adapterId: meta.adapterId }, [turn]);
        }
        const record = await load(id);
        if (!record) return { ok: false, reason: 'not_found' };
        if (record.turns.length >= limits.turns) return refuse();
        return await save({ ...record, updatedAt: stamp(), turns: [...record.turns, turn] }) ? { ok: true } : refuse();
      }));
    },
    delete(id: string): Promise<boolean> {
      if (!isThreadId(id)) return Promise.resolve(false);
      return enqueue(async () => {
        try {
          await unlink(fileFor(id));
          return true;
        } catch {
          return false;
        }
      });
    },
  };
}

export type ThreadStore = ReturnType<typeof createThreadStore>;
