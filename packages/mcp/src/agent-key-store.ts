// The saved provider key (plan step C3). One owner-only file, `credentials.json`, in the per-user state
// directory. The value is returned only by `read()`, which the host uses for the adapter environment.
// Nothing here logs, and no error text ever contains the key.
import { constants, existsSync, lstatSync, realpathSync } from 'node:fs';
import { lstat, open, readdir, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { ensureDirectories, writeFileAtomic } from './agent-store.js';

export const CREDENTIALS_FILE = 'credentials.json';
/** Key saving ships OFF until the owner records probe A5 part 2 (G6). Only the override turns it on. */
export const KEY_STORAGE_DEFAULT = false;
export const KEY_STORAGE_OFF_REASON = 'exposure_unverified';
export const KEY_STORAGE_OVERRIDE = 'BLOCKBASE_AGENT_KEY_STORAGE';
export const KEY_LIMITS = { min: 8, max: 512 } as const;
/** A key file larger than this is refused as insecure and never read into memory. */
export const KEY_FILE_LIMIT = 64 * 1024;

export type KeyUnavailableReason =
  | 'platform_unsupported' | 'insecure_permissions' | 'persistence_off' | 'storage_unwritable'
  | 'exposure_unverified' | 'exposure_risk' | 'inside_repository';
export type KeyStatus =
  | { state: 'saved'; last4: string; present: true }
  | { state: 'none'; present: false }
  | { state: 'unavailable'; reason: KeyUnavailableReason; present: boolean };
export type KeyRejection = 'empty' | 'too_short' | 'too_long' | 'invalid_characters';

/** The override, read once by the host at start (D13). Only the exact value `1` enables saving. */
export function keyStorageFromEnvironment(environment: Record<string, string | undefined>) {
  return environment[KEY_STORAGE_OVERRIDE] === '1' ? true : KEY_STORAGE_DEFAULT;
}

/** Trims, then checks length and characters (printable ASCII without spaces). The secret-like detector is not used. */
export function validateKey(input: string): { ok: true; key: string } | { ok: false; reason: KeyRejection } {
  const key = input.trim();
  if (!key) return { ok: false, reason: 'empty' };
  if (key.length < KEY_LIMITS.min) return { ok: false, reason: 'too_short' };
  if (key.length > KEY_LIMITS.max) return { ok: false, reason: 'too_long' };
  if (!/^[\x21-\x7e]+$/.test(key)) return { ok: false, reason: 'invalid_characters' };
  return { ok: true, key };
}

/** True when the directory or an ancestor contains `.git` (G16b). */
export function insideRepository(directory: string) {
  // The real path of the nearest existing ancestor, so a symlinked state directory is checked where it lives.
  let current = directory;
  for (let probe = directory; ; probe = dirname(probe)) {
    try {
      current = join(realpathSync(probe), directory.slice(probe.length));
      break;
    } catch {
      if (dirname(probe) === probe) break;
    }
  }
  for (;;) {
    if (existsSync(join(current, '.git'))) return true;
    const parent = dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

type Options = { stateDir: string; adapterId: string; platform?: NodeJS.Platform; keyStorageEnabled?: boolean };
type Loaded = { kind: 'missing' } | { kind: 'insecure' } | { kind: 'ok'; keys: Record<string, string> };

class InsecureFile extends Error {}

export function createKeyStore({ stateDir, adapterId, platform = process.platform, keyStorageEnabled = KEY_STORAGE_DEFAULT }: Options) {
  const file = join(stateDir, CREDENTIALS_FILE);
  const uid = process.getuid?.();
  let queue: Promise<unknown> = Promise.resolve();
  /** Saves and removals run one at a time, so two saves never interleave. */
  const serial = <T>(task: () => Promise<T>) => {
    const next = queue.then(task, task);
    queue = next.catch(() => undefined);
    return next;
  };

  // `lstat`, so a dangling symlink in place of the file still counts and Remove key is offered.
  const present = () => { try { lstatSync(file); return true; } catch { return false; } };

  /** Reads through a no-follow descriptor and checks that descriptor, not the path (G16a). */
  async function load(): Promise<Loaded> {
    let handle;
    try {
      handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return { kind: 'missing' };
      // ELOOP: the path is a symlink.
      if (code === 'ELOOP' || code === 'EMLINK') return { kind: 'insecure' };
      throw error;
    }
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.nlink > 1 || info.size > KEY_FILE_LIMIT || (uid !== undefined && info.uid !== uid) || (info.mode & 0o077) !== 0) {
        return { kind: 'insecure' };
      }
      const parent = await stat(stateDir);
      if ((parent.mode & 0o022) !== 0) return { kind: 'insecure' };
      let parsed: unknown;
      try {
        parsed = JSON.parse(await handle.readFile('utf8'));
      } catch {
        return { kind: 'ok', keys: {} };
      }
      const keys = (parsed as { v?: unknown; keys?: unknown })?.keys;
      if ((parsed as { v?: unknown })?.v !== 1 || !keys || typeof keys !== 'object' || Array.isArray(keys)) return { kind: 'ok', keys: {} };
      return { kind: 'ok', keys: Object.fromEntries(Object.entries(keys).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) };
    } finally {
      await handle.close();
    }
  }

  function gate(): KeyUnavailableReason | undefined {
    if (platform === 'win32') return 'platform_unsupported';
    if (insideRepository(stateDir)) return 'inside_repository';
    if (!keyStorageEnabled) return KEY_STORAGE_OFF_REASON;
    return undefined;
  }

  async function sweepTemps() {
    const names = await readdir(stateDir).catch(() => [] as string[]);
    await Promise.all(names.filter((name) => name.startsWith(`.${CREDENTIALS_FILE}.`) && name.endsWith('.tmp'))
      .map((name) => rm(join(stateDir, name), { force: true }).catch(() => undefined)));
  }

  async function write(keys: Record<string, string>) {
    await ensureDirectories([stateDir]);
    const existing = await lstat(file).catch(() => undefined);
    if (existing && !existing.isFile()) throw new InsecureFile();
    await writeFileAtomic(stateDir, file, `${JSON.stringify({ v: 1, keys })}\n`);
  }

  return {
    async status(): Promise<KeyStatus> {
      const blocked = gate();
      if (blocked) return { state: 'unavailable', reason: blocked, present: present() };
      const loaded = await load().catch(() => ({ kind: 'insecure' }) as Loaded);
      if (loaded.kind === 'insecure') return { state: 'unavailable', reason: 'insecure_permissions', present: true };
      const key = loaded.kind === 'ok' ? loaded.keys[adapterId] : undefined;
      return key ? { state: 'saved', last4: key.slice(-4), present: true } : { state: 'none', present: false };
    },

    /** Saves after validation. Returns only the last four characters. */
    save(input: string) {
      return serial(async (): Promise<
        | { ok: true; last4: string }
        | { ok: false; rejected: KeyRejection }
        | { ok: false; unavailable: KeyUnavailableReason }
      > => {
        const blocked = gate();
        if (blocked) return { ok: false, unavailable: blocked };
        const valid = validateKey(input);
        if (!valid.ok) return { ok: false, rejected: valid.reason };
        let keys: Record<string, string> = {};
        try {
          const loaded = await load();
          if (loaded.kind === 'insecure') return { ok: false, unavailable: 'insecure_permissions' };
          if (loaded.kind === 'ok') keys = loaded.keys;
          await write({ ...keys, [adapterId]: valid.key });
        } catch (error) {
          if (error instanceof InsecureFile) return { ok: false, unavailable: 'insecure_permissions' };
          return { ok: false, unavailable: 'storage_unwritable' };
        } finally {
          await sweepTemps();
        }
        return { ok: true, last4: valid.key.slice(-4) };
      });
    },

    /**
     * Removes this adapter's key; the file goes when no key is left (or when it is insecure), and leftover temp
     * files are swept. Idempotent. Rejects when the key is still there afterwards, so the host can answer 503.
     */
    remove() {
      return serial(async () => {
        const loaded = await load().catch(() => ({ kind: 'insecure' }) as Loaded);
        const rest = loaded.kind === 'ok' ? Object.fromEntries(Object.entries(loaded.keys).filter(([id]) => id !== adapterId)) : {};
        if (loaded.kind === 'ok' && Object.keys(rest).length > 0) await write(rest);
        else await rm(file, { force: true });
        await sweepTemps();
        const after = await load().catch(() => ({ kind: 'insecure' }) as Loaded);
        if (after.kind === 'insecure' || (after.kind === 'ok' && after.keys[adapterId] !== undefined)) throw new Error('key_not_removed');
      });
    },

    /** Removes leftover temporary key files (run once at host start). */
    sweep: () => serial(sweepTemps),

    /** The value for the adapter environment only. Never exposed to routes. */
    async read(): Promise<string | undefined> {
      if (gate()) return undefined;
      const loaded = await load().catch(() => ({ kind: 'insecure' }) as Loaded);
      return loaded.kind === 'ok' ? loaded.keys[adapterId] : undefined;
    },
  };
}

export type KeyStore = ReturnType<typeof createKeyStore>;
