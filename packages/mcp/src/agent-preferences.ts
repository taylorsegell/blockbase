import { randomUUID } from 'node:crypto';
import { readFile, rm, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { createWriteQueue, ensureDirectories, isWorkspaceId, isWritableDirectory, writeFileAtomic } from './agent-store.js';
import { hasSecretAssignment, looksSecretLikeValue } from './secret-like.js';

// Durable design preferences: short notes the user typed or confirmed in the panel. The model has
// no write path; the host reads a bounded, re-validated slice of them for each turn.

export const PREFERENCE_LIMITS = { noteChars: 280, notes: 50, turnNotes: 5, turnChars: 1200, fileBytes: 128 * 1024 } as const;

export type PreferenceRejection = 'empty' | 'too_long' | 'invalid_characters' | 'selection_state' | 'secret_like';
export type PreferenceWriteFailure = PreferenceRejection | 'limit' | 'off' | 'not_found';
export type Preference = { id: string; text: string; createdAt: string; updatedAt: string };
export type SelectedPreference = { id: string; text: string };
export type PreferenceState = 'on' | 'off';

const NOTE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const itemSchema = z.object({
  id: z.string().regex(NOTE_ID),
  text: z.string().min(1).max(PREFERENCE_LIMITS.noteChars),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
}).strict();
const fileSchema = z.object({ v: z.literal(1), items: z.array(itemSchema).max(PREFERENCE_LIMITS.notes) }).strict();

// Whitespace is the explicit class below, not `\s`, so other separators reach the character check.
const EDGE_SPACE = /^[ \t\r\n]+|[ \t\r\n]+$/g;
const SPACE_RUN = /[ \t\r\n]+/g;
const INVALID = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]|\p{Cf}/u;
const SELECTION_RULES: RegExp[] = [
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i,
  /\bsha256:[0-9a-f]{8,}/i,
  // An absolute path: `/` followed by a path character, or `~/`, at the start of the text or after whitespace.
  /(?:^|\s)(?:\/[A-Za-z0-9._~-]|~\/)/,
  /(?<![A-Za-z0-9])[A-Za-z]:[\\/]/,
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s?#]*\?\S/i,
];

/** Validates and normalizes one note. A rejection carries a reason code only, never the text. */
export function validatePreferenceText(text: string): { ok: true; text: string } | { ok: false; reason: PreferenceRejection } {
  const normalized = text.replace(EDGE_SPACE, '').replace(SPACE_RUN, ' ');
  if (!normalized) return { ok: false, reason: 'empty' };
  if (normalized.length > PREFERENCE_LIMITS.noteChars) return { ok: false, reason: 'too_long' };
  if (INVALID.test(normalized)) return { ok: false, reason: 'invalid_characters' };
  if (SELECTION_RULES.some((rule) => rule.test(normalized))) return { ok: false, reason: 'selection_state' };
  if (looksSecretLikeValue(normalized) || hasSecretAssignment(normalized)) return { ok: false, reason: 'secret_like' };
  return { ok: true, text: normalized };
}

/**
 * The notes sent with one turn: stored notes that still validate, newest `updatedAt` first (ties by
 * `id`), stopping at the first note that would exceed the note or character budget.
 */
export function selectPreferences(
  items: Preference[],
  { maxItems = PREFERENCE_LIMITS.turnNotes, maxChars = PREFERENCE_LIMITS.turnChars }: { maxItems?: number; maxChars?: number } = {},
): SelectedPreference[] {
  const ordered = items
    .filter((item) => validatePreferenceText(item.text).ok)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
  const selected: SelectedPreference[] = [];
  let chars = 0;
  for (const { id, text } of ordered) {
    if (selected.length + 1 > maxItems || chars + text.length > maxChars) break;
    selected.push({ id, text });
    chars += text.length;
  }
  return selected;
}

export function createPreferenceStore({ stateDir, workspaceId }: { stateDir: string; workspaceId: string }) {
  if (!isWorkspaceId(workspaceId)) throw new Error('Invalid workspace id');
  if (!isAbsolute(stateDir)) throw new Error('The state directory must be absolute');
  const directory = join(stateDir, 'preferences');
  const file = join(directory, `${workspaceId}.json`);
  const enqueue = createWriteQueue();
  let failed = false;
  let lastStamp = 0;

  function stamp() {
    lastStamp = Math.max(Date.now(), lastStamp + 1);
    return new Date(lastStamp).toISOString();
  }

  // Bounded, strict read. A missing, oversized, corrupt or schema-invalid file, or any read error, lists no notes.
  async function read(): Promise<Preference[]> {
    try {
      if ((await stat(file)).size > PREFERENCE_LIMITS.fileBytes) return [];
      const parsed = fileSchema.safeParse(JSON.parse(await readFile(file, 'utf8')));
      return parsed.success ? parsed.data.items : [];
    } catch {
      return [];
    }
  }

  async function save(items: Preference[]) {
    await ensureDirectories([stateDir, directory]);
    await writeFileAtomic(directory, file, JSON.stringify({ v: 1, items }));
  }

  async function guarded<T>(task: () => Promise<T>): Promise<T | { ok: false; reason: 'off' }> {
    if (failed || !(await isWritableDirectory(directory))) return { ok: false, reason: 'off' };
    try {
      return await task();
    } catch {
      failed = true;
      return { ok: false, reason: 'off' };
    }
  }

  type ItemResult = { ok: true; item: Preference } | { ok: false; reason: PreferenceWriteFailure };
  type PlainResult = { ok: true } | { ok: false; reason: 'off' | 'not_found' };

  return {
    /** `off` when the directory is unwritable or a write failed. Creates nothing. */
    async status(): Promise<PreferenceState> {
      return failed || !(await isWritableDirectory(directory)) ? 'off' : 'on';
    },
    list: read,
    create(text: string): Promise<ItemResult> {
      const valid = validatePreferenceText(text);
      if (!valid.ok) return Promise.resolve(valid);
      return enqueue(() => guarded(async (): Promise<ItemResult> => {
        const items = await read();
        if (items.length >= PREFERENCE_LIMITS.notes) return { ok: false, reason: 'limit' };
        const now = stamp();
        const item = { id: randomUUID(), text: valid.text, createdAt: now, updatedAt: now };
        await save([...items, item]);
        return { ok: true, item };
      }));
    },
    update(id: string, text: string): Promise<ItemResult> {
      const valid = validatePreferenceText(text);
      if (!valid.ok) return Promise.resolve(valid);
      if (!NOTE_ID.test(id)) return Promise.resolve({ ok: false, reason: 'not_found' });
      return enqueue(() => guarded(async (): Promise<ItemResult> => {
        const items = await read();
        const current = items.find((item) => item.id === id);
        if (!current) return { ok: false, reason: 'not_found' };
        const item = { ...current, text: valid.text, updatedAt: stamp() };
        await save(items.map((entry) => entry.id === id ? item : entry));
        return { ok: true, item };
      }));
    },
    remove(id: string): Promise<PlainResult> {
      if (!NOTE_ID.test(id)) return Promise.resolve({ ok: false, reason: 'not_found' });
      return enqueue(() => guarded(async (): Promise<PlainResult> => {
        const items = await read();
        if (!items.some((item) => item.id === id)) return { ok: false, reason: 'not_found' };
        await save(items.filter((item) => item.id !== id));
        return { ok: true };
      }));
    },
    /** Removes every note of this workspace. A missing file stays missing. */
    reset(): Promise<PlainResult> {
      return enqueue(() => guarded(async (): Promise<PlainResult> => {
        await rm(file, { force: true });
        return { ok: true };
      }));
    },
  };
}

export type PreferenceStore = ReturnType<typeof createPreferenceStore>;
