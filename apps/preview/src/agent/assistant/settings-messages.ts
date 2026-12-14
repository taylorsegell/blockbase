/**
 * Pure helpers for the Settings view and connect failures: messages, counters and labels.
 * Erasable TypeScript only, so Node's test runner can import it directly. No sentence here repeats
 * text the user typed, and none is the old generic "Could not reach the agent."
 */

export const INSTRUCTION_LIMIT = 2000;
export const REVIEW_BEFORE_SHARING = 'Review before you share this.';
export const DIAGNOSTICS_NOTE = 'The block can include parts of the conversation or files. Secrets are removed where they can be recognized, but it is not guaranteed clean.';
/** The probe budget is 30 seconds of setup plus teardown (probe A8 branch, provisional). */
export const PROBE_DURATION_NOTE = 'Test connection can take up to 40 seconds.';

/** The fixed sign-in instruction. Blockbase never runs a login; the user runs the adapter's own login in a terminal. */
export const SIGN_IN_HINT = 'If the agent is not signed in, run `claude` in a terminal and complete its login, or save an API key below. Then choose Test connection.';

const CONNECT_FAILURES: Record<string, string> = {
  'adapter_unavailable:binary_missing': 'The agent command was not found. Check the adapter command in the agent configuration, then retry.',
  'adapter_unavailable:timeout': 'The agent took too long to start. Retry; a first start can be slow while the adapter downloads.',
  'adapter_unavailable:unknown': 'The agent could not start. Open Settings, choose Test connection and check the diagnostics, then retry.',
  'unsupported_capability:protocol_mismatch': 'The agent speaks a different protocol version. Update the adapter, then retry.',
  'unsupported_capability:unsupported_capability': 'The configured permission mode is not offered by this agent. Pick another mode in Settings, then retry.',
  unsupported_capability: 'This agent does not support a feature Blockbase needs. Check the adapter in Settings, then retry.',
  adapter_unavailable: 'The agent could not start. Open Settings and choose Test connection to see why.',
  session_limit: 'Too many agent sessions are open. Close another panel or wait, then retry.',
  host_closing: 'The catalog host is shutting down. Restart `blockbase ui`, then retry.',
  adapter_disconnected: 'The agent disconnected. Your next message starts a new session.',
  turn_in_progress: 'The agent is still answering. Wait for it to finish or choose Stop.',
  thread_not_found: 'That conversation is no longer stored. A new conversation will start.',
  thread_in_use: 'That conversation is open elsewhere. A new conversation will start.',
};
const CONNECT_FALLBACK = 'The agent connection failed for an unexpected reason. Open Settings and choose Test connection for details.';

/** A distinct sentence and next step for each host error code (and reason, when the host sends one). */
export function connectFailureMessage(code: string | undefined, reason?: string): string {
  if (code && reason && Object.hasOwn(CONNECT_FAILURES, `${code}:${reason}`)) return CONNECT_FAILURES[`${code}:${reason}`];
  if (code && Object.hasOwn(CONNECT_FAILURES, code)) return CONNECT_FAILURES[code];
  return CONNECT_FALLBACK;
}

const INSTRUCTION_REJECTIONS: Record<string, string> = {
  empty: 'Write some instructions before saving, or choose Clear to remove them.',
  too_long: 'Keep instructions to 2,000 characters or fewer.',
  secret_like: 'This looks like a secret, so it was not saved. Put keys in the API key section. Avoid a colon or equals sign after words like secret, password or key, and avoid one unbroken run of 40 or more letters and digits that is not a file path. File paths are fine, also in backticks or parentheses, with a trailing comma or a line number.',
};
const INSTRUCTION_FALLBACK = 'The instructions could not be saved. Try again.';

export function instructionRejection(reason: string | undefined): string {
  return (reason !== undefined && Object.hasOwn(INSTRUCTION_REJECTIONS, reason) && INSTRUCTION_REJECTIONS[reason]) || INSTRUCTION_FALLBACK;
}

const SETTING_REJECTIONS: Record<string, string> = {
  unknown_model: 'That model is not offered by this agent. Run Test connection to refresh the list.',
  mode_not_offered: 'That permission mode is not offered by this agent.',
  persistence_off: 'Settings cannot be stored because the state directory is unavailable.',
};

export function settingRejection(code: string | undefined, reason: string | undefined): string {
  if (code === 'settings_rejected' && reason && Object.hasOwn(INSTRUCTION_REJECTIONS, reason)) return INSTRUCTION_REJECTIONS[reason];
  if (reason && Object.hasOwn(SETTING_REJECTIONS, reason)) return SETTING_REJECTIONS[reason];
  if (code && Object.hasOwn(SETTING_REJECTIONS, code)) return SETTING_REJECTIONS[code];
  return 'The setting could not be saved. Try again.';
}

/** D8 normalization, the same rule as the host: CRLF and CR to LF; strip Cc, Cf and separators except LF and TAB; trim. */
export function normalizeInstructionDraft(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (character) => character === '\n' || character === '\t' ? character : '')
    .trim();
}

/** The counter: string length (UTF-16 code units) of the normalized draft. */
export function instructionLength(text: string): number {
  return normalizeInstructionDraft(text).length;
}

export function canSaveInstructions(text: string): boolean {
  const length = instructionLength(text);
  return length > 0 && length <= INSTRUCTION_LIMIT;
}

export function instructionCounter(text: string): { label: string; over: boolean } {
  const length = instructionLength(text);
  return { label: `${length.toLocaleString('en-US')} / 2,000`, over: length > INSTRUCTION_LIMIT };
}

const KEY_UNAVAILABLE: Record<string, string> = {
  platform_unsupported: 'Saving a key is not available on Windows yet. Use the agent sign-in or an ANTHROPIC_API_KEY in the environment.',
  insecure_permissions: 'The saved key file has loose permissions or is not a plain file, so it is not used. Remove the key and save it again.',
  persistence_off: 'Saving a key is off because nothing can be stored on this host.',
  storage_unwritable: 'The key could not be stored because the state directory is not writable.',
  exposure_unverified: 'Saving a key is turned off until Blockbase verifies that the agent’s own tools cannot read it. Use the agent sign-in, or set ANTHROPIC_API_KEY in the environment that starts the catalog.',
  exposure_risk: 'Saving a key is turned off because the agent’s own tools could read it. Use the agent sign-in instead.',
  inside_repository: 'The state directory is inside a git checkout, so a key is never saved there.',
};

export type KeyView = { state: 'saved' | 'none' | 'unavailable'; last4?: string; reason?: string; environment?: boolean };

export function keyStatusText(key: KeyView): string {
  if (key.state === 'saved') return `Key saved, ending in ${key.last4 ?? '????'}`;
  if (key.state === 'none') return 'No key saved. A key is optional; the agent sign-in works without one.';
  return (key.reason && Object.hasOwn(KEY_UNAVAILABLE, key.reason) && KEY_UNAVAILABLE[key.reason]) || 'Saving a key is not available.';
}

export const PASS_THROUGH_NOTE = 'An ANTHROPIC_API_KEY from the environment that started the catalog is passed to the agent.';

/** Credential-priority notes (probe A4). The REF file selects "not_verified" until the owner records the probe. */
export const CREDENTIAL_PRIORITY_NOTES = {
  key_wins: 'When a key is saved, the agent uses it instead of the sign-in. Remove the key to go back to the sign-in.',
  sign_in_wins: 'When the agent is signed in, it uses the sign-in; a saved key is used only when it is not signed in.',
  not_verified: 'Which one the agent uses when it is both signed in and given a key has not been verified yet.',
} as const;
export const CREDENTIAL_PRIORITY: keyof typeof CREDENTIAL_PRIORITY_NOTES = 'not_verified';

export type ConnectionView = { state: 'unchecked' | 'ready' | 'failed' | 'busy' | 'checking'; reason?: string; signInChecked?: boolean };

/** "Ready" only when sign-in was actually checked (G9); otherwise "Agent started; sign-in not checked". */
export function connectionLabel(connection: ConnectionView): string {
  switch (connection.state) {
    case 'unchecked': return 'Not checked';
    case 'checking': return 'Checking';
    case 'busy': return 'Busy';
    case 'failed': return 'Failed';
    case 'ready': return connection.signInChecked ? 'Ready' : 'Agent started; sign-in not checked';
  }
}

const PROBE_REASONS: Record<string, string> = {
  binary_missing: 'The agent command was not found. Check the adapter command in the agent configuration.',
  timeout: 'The agent did not finish starting in time. Try again; a first start can be slow.',
  protocol_mismatch: 'The agent speaks a different protocol version. Update the adapter.',
  unsupported_capability: 'The configured permission mode is not offered by this agent.',
  session_limit: 'Too many agent sessions are open. Close one and try again.',
  host_closing: 'The catalog host is shutting down.',
  busy: 'The agent is busy with a message or another check. Try again when it finishes.',
  unknown: 'The agent could not start. Check the diagnostics below.',
};

export function connectionReason(reason: string | undefined): string {
  return (reason && Object.hasOwn(PROBE_REASONS, reason) && PROBE_REASONS[reason]) || '';
}

export const MODEL_TEXT = {
  scope: 'The default applies to new conversations.',
  scopeLive: 'Picking a model also switches this conversation when no answer is running.',
  liveRefused: 'The agent is answering, so the model applies to the next conversation.',
  noOption: 'Default (this agent does not offer a model choice)',
  unknown: 'Run Test connection to load models.',
} as const;

export const SETTINGS_DURING_TURN = 'Changes apply to the next message.';
export const PERMISSION_TEXT = 'The mode applies to all your projects on this computer. Only Manual, Accept edits and Plan are offered. Modes that skip permission checks are never offered.';
export const UNSAVED_INSTRUCTIONS = 'Your custom instructions have unsaved changes. Save them, or press Escape or Back again to discard them.';

/** The disabled entry shown when no mode is saved and the adapter started in a mode outside the three offered. */
export function adapterModeLabel(modeId: string): string {
  return `Adapter default (${modeId})`;
}

export const CONFIRM = {
  removeKey: 'Remove the saved key? The agent falls back to its sign-in or the environment.',
  resetSettings: 'Reset model, permission mode and custom instructions? The saved key, conversations and design preferences stay.',
} as const;

/** Feedback for the diagnostics Copy button; it clears after `COPY_FEEDBACK_MS`. */
export const COPY_FEEDBACK = { copied: 'Copied', manual: 'Press Cmd/Ctrl+C to copy' } as const;
export const COPY_FEEDBACK_MS = 4000;

const KEY_REJECTIONS: Record<string, string> = {
  empty: 'Paste a key before saving.',
  too_short: 'That key is too short. Check that you pasted the whole key.',
  too_long: 'That key is too long. Check that you pasted only the key.',
  invalid_characters: 'Keys contain no spaces or hidden characters. Paste the key again.',
};

/** The sentence for a key save that failed: a rejection reason, or the unavailable state with its reason. */
export function keySaveFailure(code: string | undefined, reason: string | undefined): string {
  if (code === 'key_rejected') return (reason && Object.hasOwn(KEY_REJECTIONS, reason) && KEY_REJECTIONS[reason]) || 'The key was not accepted. Paste it again.';
  if (code === 'key_storage_unavailable') return keyStatusText({ state: 'unavailable', reason });
  return 'The key could not be saved. Try again.';
}
