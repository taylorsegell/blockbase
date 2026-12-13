// Temporary state directories for tests that start an agent host or open a thread store.
// This file is not a test file (no `.test.mjs` suffix). Later phases import both exports;
// keep their names and behavior stable.
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PREFIX = 'blockbase-state-';

/**
 * Creates a fresh temporary state directory for one test and removes it in `t.after`.
 * `t.after` hooks run in registration order, so register any host `close()` before calling this.
 */
export async function useTempState(t) {
  const directory = await mkdtemp(join(realpathSync(tmpdir()), PREFIX));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

/**
 * Points `BLOCKBASE_STATE_DIR` at a fresh temporary directory for the whole test file.
 * Call it at file scope and pass the returned cleanup to the file's `after` hook.
 */
export function useTempStateEnv() {
  const previous = process.env.BLOCKBASE_STATE_DIR;
  const directory = mkdtempSync(join(realpathSync(tmpdir()), PREFIX));
  process.env.BLOCKBASE_STATE_DIR = directory;
  return () => {
    if (previous === undefined) delete process.env.BLOCKBASE_STATE_DIR;
    else process.env.BLOCKBASE_STATE_DIR = previous;
    rmSync(directory, { recursive: true, force: true });
  };
}
