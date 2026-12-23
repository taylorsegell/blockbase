import { randomUUID } from 'node:crypto';
import { link, mkdir, readFile, readdir, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { stableStringify } from '@blockbase/contracts';
import { RevisionLockError } from './revisions/errors.js';

const OWNER_FILE = 'owner.json';
const FOLDER_LOCK = /^(?:metadata|tags)\.json(?:\.[^/]+)?\.lock$/;

export class MetadataConflictError extends Error {
  readonly code = 'METADATA_CONFLICT';
  constructor(message: string, readonly details: { expectedVersion: number; actualVersion: number; lockPath?: string }) { super(message); }
}

type LockOwner = { pid: number; hostname: string; token: string };

/** What a lock records about its holder, so a lock left by a stopped program can be recognized later. */
export function lockOwnerRecord(): string {
  return stableStringify({ pid: process.pid, hostname: hostname(), acquiredAt: new Date().toISOString(), token: randomUUID() });
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

function busyError(message: string, lockPath: string): MetadataConflictError {
  return new MetadataConflictError(`${message} The lock is ${lockPath}`, { expectedVersion: -1, actualVersion: -1, lockPath });
}

/**
 * Locks one catalog root file with a `<file>.lock` folder, waiting briefly for
 * another holder. Older builds use the same folder, so both respect it.
 */
export async function acquireFolderLock(path: string, busyMessage: string): Promise<() => Promise<void>> {
  const lockPath = `${path}.lock`;
  await mkdir(dirname(lockPath), { recursive: true });
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      await mkdir(lockPath);
    } catch (error) {
      if (errorCode(error) !== 'EEXIST') throw error;
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 5));
      continue;
    }
    const release = () => rm(lockPath, { recursive: true, force: true });
    try {
      await writeFile(join(lockPath, OWNER_FILE), lockOwnerRecord());
    } catch (error) {
      await release();
      throw error;
    }
    return release;
  }
  throw busyError(busyMessage, lockPath);
}

async function readOwner(lockPath: string, folder: boolean): Promise<LockOwner | undefined> {
  try {
    const value = JSON.parse(await readFile(folder ? join(lockPath, OWNER_FILE) : lockPath, 'utf8')) as Partial<LockOwner> | null;
    if (!value || !Number.isInteger(value.pid) || (value.pid as number) < 1 || typeof value.hostname !== 'string' || typeof value.token !== 'string' || !value.token) return undefined;
    return value as LockOwner;
  } catch {
    return undefined;
  }
}

/** Only a process this computer reports as gone counts; anything uncertain is treated as held. */
function ownerStopped(owner: LockOwner): boolean {
  if (owner.hostname !== hostname()) return false;
  try {
    process.kill(owner.pid, 0);
    return false;
  } catch (error) {
    return errorCode(error) === 'ESRCH';
  }
}

async function clearStaleLock(lockPath: string, folder: boolean): Promise<void> {
  const owner = await readOwner(lockPath, folder);
  if (!owner || !ownerStopped(owner)) return;
  const moved = `${lockPath.slice(0, -'.lock'.length)}.${randomUUID()}.lock`;
  try {
    await rename(lockPath, moved);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return;
    throw error;
  }
  if ((await readOwner(moved, folder))?.token === owner.token) {
    await rm(moved, { recursive: true, force: true });
    return;
  }
  // Another program cleared the stale lock and took a new one in between. Put
  // its lock back without replacing one that may have been taken since.
  try {
    if (folder) await rename(moved, lockPath);
    else {
      await link(moved, lockPath);
      await unlink(moved);
    }
  } catch (error) {
    if (!['EEXIST', 'ENOTEMPTY', 'ENOENT'].includes(errorCode(error) ?? '')) throw error;
  }
  throw folder
    ? busyError('Another program just took a catalog lock; retry the change.', lockPath)
    : new RevisionLockError(`Another program just took a component lock; retry the change. The lock is ${lockPath}`, { lockPath });
}

/**
 * Removes block, `metadata.json` and `tags.json` locks whose program stopped
 * without releasing them. Locks that may still be in use are left in place.
 */
export async function clearStaleLocks(catalogRoot: string): Promise<void> {
  const root = resolve(catalogRoot);
  for (const name of await readdir(root).catch(() => [])) {
    if (FOLDER_LOCK.test(name)) await clearStaleLock(join(root, name), true);
  }
  const components = join(root, 'components');
  for (const namespace of await readdir(components, { withFileTypes: true }).catch(() => [])) {
    if (!namespace.isDirectory()) continue;
    for (const entry of await readdir(join(components, namespace.name), { withFileTypes: true }).catch(() => [])) {
      if (entry.isFile() && entry.name.endsWith('.lock')) await clearStaleLock(join(components, namespace.name, entry.name), false);
    }
  }
}

export function lockExists(path: string): Promise<boolean> {
  return stat(`${path}.lock`).then(() => true, () => false);
}
