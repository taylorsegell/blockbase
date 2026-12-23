import { statSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const GROUP_MS = 100;

/** Changes with every write to the file, including one that keeps its size and modified time. Undefined when it is gone. */
function signatureOf(path: string): string | undefined {
  const stats = statSync(path, { bigint: true, throwIfNoEntry: false });
  return stats && `${stats.ino}:${stats.ctimeNs}`;
}

async function manifestSignatures(componentsDir: string): Promise<Map<string, string | undefined>> {
  const signatures = new Map<string, string | undefined>();
  for (const namespace of await readdir(componentsDir).catch(() => [])) {
    for (const slug of await readdir(join(componentsDir, namespace)).catch(() => [])) {
      const path = join(componentsDir, namespace, slug, 'component.json');
      const signature = signatureOf(path);
      if (signature !== undefined) signatures.set(path, signature);
    }
  }
  return signatures;
}

/**
 * Decides when open pages reload the catalog. File events of one change can
 * arrive any time apart, so a change made by this server is announced once when
 * it is done, and the events for the files it wrote are then ignored. Changes
 * from other programs are announced after a short pause.
 */
export function createCatalogRefresh(componentsDir: string, send: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = 0;
  let waiting = false;
  /** Files as they were at the last announced change. Undefined means the change removed the file. */
  const announced = new Map<string, string | undefined>();

  const fileChanged = (file: string) => {
    const path = resolve(file);
    if (announced.has(path)) {
      if (announced.get(path) === signatureOf(path)) return;
      announced.delete(path);
    }
    clearTimeout(timer);
    if (running > 0) waiting = true;
    else timer = setTimeout(() => (running > 0 ? (waiting = true) : send()), GROUP_MS);
  };

  /** Runs one change to any number of blocks, then announces it once. Announces nothing when no block was written. */
  const asOneChange = async <T>(run: () => Promise<T>): Promise<T> => {
    running += 1;
    try {
      const before = await manifestSignatures(componentsDir);
      try {
        return await run();
      } finally {
        const after = await manifestSignatures(componentsDir);
        for (const path of new Set([...before.keys(), ...after.keys()])) {
          if (before.get(path) === after.get(path)) continue;
          announced.set(path, after.get(path));
          waiting = true;
        }
      }
    } finally {
      running -= 1;
      if (running === 0 && waiting) {
        waiting = false;
        clearTimeout(timer);
        send();
      }
    }
  };

  return { fileChanged, asOneChange };
}
