/**
 * Pure helpers for the Design preferences view: messages, counters and labels.
 * Erasable TypeScript only, so Node's test runner can import it directly. No sentence here
 * repeats the text the user submitted.
 */

export const PREFERENCE_LIMIT = 280;
export const UNAVAILABLE_MESSAGE = 'Preferences are unavailable';

const REJECTIONS: Record<string, string> = {
  empty: 'Write a preference before adding it.',
  too_long: 'Keep a preference to 280 characters or fewer.',
  invalid_characters: 'Remove hidden or control characters, then try again.',
  selection_state: 'Preferences cannot hold ids, revision ids, file paths or links with query strings.',
  secret_like: 'This looks like a secret or credential, so it was not saved.',
  limit: 'You have reached 50 preferences. Forget one before adding another.',
};
const GENERIC_REJECTION = 'The preference could not be saved. Try again.';

/** One plain sentence per rejection reason from the host; a generic sentence for anything else. */
export function rejectionMessage(reason: string | undefined): string {
  return (reason !== undefined && Object.hasOwn(REJECTIONS, reason) && REJECTIONS[reason]) || GENERIC_REJECTION;
}

/** Trim, then collapse every run of spaces, tabs and line breaks to one space (the host's rule). */
export function normalizeDraft(text: string): string {
  return text.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '').replace(/[ \t\r\n]+/g, ' ');
}

/** Characters left under the limit after normalization; negative when over. */
export function remainingCharacters(text: string, limit = PREFERENCE_LIMIT): number {
  return limit - normalizeDraft(text).length;
}

export function canSubmit(text: string): boolean {
  const length = normalizeDraft(text).length;
  return length > 0 && length <= PREFERENCE_LIMIT;
}

/** The label under a user message for the notes its turn used. Empty when none were used. */
export function usedLabel(count: number, restored: boolean): string {
  if (count <= 0) return '';
  if (restored) return `${count} ${count === 1 ? 'preference' : 'preferences'} used (text no longer stored)`;
  return `Design preferences used (${count})`;
}

/** The add-field prefill for "Save as preference". It is never submitted automatically. */
export function saveAsPreferenceDraft(userText: string): string {
  return normalizeDraft(userText).slice(0, PREFERENCE_LIMIT);
}
