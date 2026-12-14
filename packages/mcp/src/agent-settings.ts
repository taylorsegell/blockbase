// Host-owned agent settings: per-user `<stateDir>/settings.json` (model and permission mode per adapter)
// and per-workspace custom instructions in `<stateDir>/instructions/<workspaceId>.json`.
import { readFile, rm, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { createWriteQueue, ensureDirectories, isWorkspaceId, isWritableDirectory, writeFileAtomic } from './agent-store.js';
import { hasSecretAssignment, looksSecretLikeValue } from './secret-like.js';

export const INSTRUCTION_LIMIT = 2000;
export const SETTINGS_LIMITS = { fileBytes: 16 * 1024, adapters: 8, modelChars: 200 } as const;
/** The only permission modes Blockbase ever offers. `bypassPermissions` and `auto` are never offered. */
export const ALLOWED_MODES = ['default', 'acceptEdits', 'plan'] as const;
export type AllowedMode = (typeof ALLOWED_MODES)[number];
export type InstructionRejection = 'empty' | 'too_long' | 'secret_like';
export type AdapterSettings = { model?: string; mode?: AllowedMode };
export type SettingsState = 'on' | 'off';

const adapterSettingsSchema = z.object({
  model: z.string().min(1).max(SETTINGS_LIMITS.modelChars).optional(),
  mode: z.enum(ALLOWED_MODES).optional(),
}).strict();
const settingsFileSchema = z.object({
  v: z.literal(1),
  adapters: z.record(z.string().min(1).max(128), adapterSettingsSchema)
    .refine((adapters) => Object.keys(adapters).length <= SETTINGS_LIMITS.adapters),
}).strict();
const instructionsFileSchema = z.object({ v: z.literal(1), text: z.string().min(1), updatedAt: z.string().datetime() }).strict();

// Unicode control (Cc) and invisible format (Cf) characters, plus the line and paragraph separators.
// Line feed and tab are handled before this class is applied, so they survive.
const STRIPPED = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/** D8 normalization: CRLF and lone CR to LF; strip Cc, Cf, U+2028, U+2029 except LF and TAB; trim. */
export function normalizeInstructionText(text: string) {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(STRIPPED, (character) => character === '\n' || character === '\t' ? character : '')
    .trim();
}

/** Normalizes, then rejects `empty`, `too_long` (string length over 2,000) or `secret_like` (path-tolerant). */
export function validateInstructionText(text: string): { ok: true; text: string } | { ok: false; reason: InstructionRejection } {
  const normalized = normalizeInstructionText(text);
  if (!normalized) return { ok: false, reason: 'empty' };
  if (normalized.length > INSTRUCTION_LIMIT) return { ok: false, reason: 'too_long' };
  if (looksSecretLikeValue(normalized, { pathTolerant: true }) || hasSecretAssignment(normalized)) return { ok: false, reason: 'secret_like' };
  return { ok: true, text: normalized };
}

export function isAllowedMode(mode: string): mode is AllowedMode {
  return (ALLOWED_MODES as readonly string[]).includes(mode);
}

async function readBounded<T>(file: string, schema: z.ZodType<T>): Promise<T | undefined> {
  try {
    if ((await stat(file)).size > SETTINGS_LIMITS.fileBytes) return undefined;
    const parsed = schema.safeParse(JSON.parse(await readFile(file, 'utf8')));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export function createSettingsStore({ stateDir, workspaceId }: { stateDir: string; workspaceId: string }) {
  if (!isWorkspaceId(workspaceId)) throw new Error('Invalid workspace id');
  if (!isAbsolute(stateDir)) throw new Error('The state directory must be absolute');
  const settingsFile = join(stateDir, 'settings.json');
  const instructionsDirectory = join(stateDir, 'instructions');
  const instructionsFile = join(instructionsDirectory, `${workspaceId}.json`);
  const enqueue = createWriteQueue();
  let failed = false;

  async function readAll() {
    return (await readBounded(settingsFile, settingsFileSchema))?.adapters ?? {};
  }

  async function guarded<T>(task: () => Promise<T>): Promise<T | { ok: false; reason: 'off' }> {
    if (failed || !(await isWritableDirectory(stateDir))) return { ok: false, reason: 'off' };
    try {
      return await task();
    } catch {
      failed = true;
      return { ok: false, reason: 'off' };
    }
  }

  return {
    /** `off` when the state directory is unwritable or a write failed. Creates nothing. */
    async status(): Promise<SettingsState> {
      return failed || !(await isWritableDirectory(stateDir)) ? 'off' : 'on';
    },
    /** This adapter's settings; a missing, oversized or invalid file means defaults. Creates nothing. */
    async read(adapterId: string): Promise<AdapterSettings> {
      return (await readAll())[adapterId] ?? {};
    },
    /** Applies a patch (`null` clears a field) and returns the new settings. */
    update(adapterId: string, patch: { model?: string | null; mode?: AllowedMode | null }) {
      return enqueue(() => guarded(async (): Promise<{ ok: true; settings: AdapterSettings } | { ok: false; reason: 'limit' }> => {
        const adapters = await readAll();
        const next: AdapterSettings = { ...adapters[adapterId] };
        if (patch.model !== undefined) {
          if (patch.model === null) delete next.model;
          else next.model = patch.model;
        }
        if (patch.mode !== undefined) {
          if (patch.mode === null) delete next.mode;
          else next.mode = patch.mode;
        }
        const updated = { ...adapters, [adapterId]: next };
        if (!Object.keys(next).length) delete updated[adapterId];
        if (Object.keys(updated).length > SETTINGS_LIMITS.adapters) return { ok: false, reason: 'limit' };
        await ensureDirectories([stateDir]);
        await writeFileAtomic(stateDir, settingsFile, JSON.stringify({ v: 1, adapters: updated }));
        return { ok: true, settings: next };
      }));
    },
    /** Clears model, mode and this workspace's instructions. Touches no other file. */
    reset(adapterId: string) {
      return enqueue(() => guarded(async (): Promise<{ ok: true }> => {
        const adapters = await readAll();
        if (adapterId in adapters) {
          delete adapters[adapterId];
          await writeFileAtomic(stateDir, settingsFile, JSON.stringify({ v: 1, adapters }));
        }
        await rm(instructionsFile, { force: true });
        return { ok: true };
      }));
    },
    /** Stored instructions, re-validated: text that no longer passes reads as none. Creates nothing. */
    async readInstructions(): Promise<string | null> {
      const stored = await readBounded(instructionsFile, instructionsFileSchema);
      if (!stored) return null;
      const valid = validateInstructionText(stored.text);
      return valid.ok && valid.text === stored.text ? stored.text : null;
    },
    saveInstructions(text: string) {
      const valid = validateInstructionText(text);
      if (!valid.ok) return Promise.resolve(valid);
      return enqueue(() => guarded(async (): Promise<{ ok: true; text: string }> => {
        await ensureDirectories([stateDir, instructionsDirectory]);
        await writeFileAtomic(instructionsDirectory, instructionsFile, JSON.stringify({ v: 1, text: valid.text, updatedAt: new Date().toISOString() }));
        return { ok: true, text: valid.text };
      }));
    },
    clearInstructions() {
      return enqueue(() => guarded(async (): Promise<{ ok: true }> => {
        await rm(instructionsFile, { force: true });
        return { ok: true };
      }));
    },
  };
}

export type SettingsStore = ReturnType<typeof createSettingsStore>;
