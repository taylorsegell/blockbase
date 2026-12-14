// One rule set for secret-like text, shared by project-context evidence and design preferences.
// It is a best-effort filter: the user sees every stored note, and the contract doc lists the
// known misses and false positives.

// Non-global, so `.test` keeps no `lastIndex` state between calls.
const SECRET_NAME = /(?:secret|password|passwd|credential|(?:api|access|private)[_-]?key|auth[_-]?token|\.env(?:\.|$))/i;

/** True for a file, token or setting name that looks like it holds a secret. */
export function isSecretLikeName(name: string) {
  return SECRET_NAME.test(name);
}

// A prefix counts only at the start of a token: no letter or digit right before it.
const START = '(?<![A-Za-z0-9])';
export const VALUE_RULES: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY/,
  /\bAuthorization\s*:/i,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/,
  /:\/\/[^\s/@:]*:[^\s/@]+@/,
  /[0-9a-f]{32,}/i,
  new RegExp(`${START}sk[-_][A-Za-z0-9_-]{8,}`),
  new RegExp(`${START}[pr]k_(?:live|test)_[A-Za-z0-9]{4,}`),
  new RegExp(`${START}(?:gh[pousr]_|github_pat_|glpat-)[A-Za-z0-9_-]{8,}`),
  new RegExp(`${START}xox[abprs]-[A-Za-z0-9-]{4,}`),
  new RegExp(`${START}AKIA[A-Z0-9]{8,}`),
  new RegExp(`${START}AIza[A-Za-z0-9_-]{30,}`),
  new RegExp(`${START}npm_[A-Za-z0-9]{30,}`),
  new RegExp(`${START}eyJ[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+`),
];
export const BASE64_RUN = /[A-Za-z0-9+/_=-]{40,}/g;

const TOKEN_LEAD = /^[`'"([{<]+/;
const TOKEN_TAIL = /[`'")\]}>,.;:!?]+$/;
const LINE_SUFFIX = /:\d+(?::\d+)?$/;
const PATH_CHARS = /^[A-Za-z0-9._@~/-]+$/;

/**
 * True when a whitespace-delimited token is a file path: after trimming quotes, brackets, trailing
 * punctuation and a `:<line>` or `:<line>:<column>` suffix, it starts with `/`, `~/`, `./`, `../` or a
 * drive prefix, or ends in a 1 to 8 character extension, and holds only letters, digits and `._@~/-`.
 */
export function isPathShapedToken(token: string) {
  let value = token;
  for (let previous = ''; previous !== value;) {
    previous = value;
    value = value.replace(TOKEN_LEAD, '').replace(TOKEN_TAIL, '').replace(LINE_SUFFIX, '');
  }
  const drive = /^[A-Za-z]:[\\/]/.test(value);
  const body = drive ? value.slice(2).replaceAll('\\', '/') : value;
  if (!body || !PATH_CHARS.test(body)) return false;
  return drive || /^(?:\/|~\/|\.\/|\.\.\/)/.test(body) || /\.[A-Za-z0-9]{1,8}$/.test(body);
}

function tokenAround(text: string, start: number, end: number) {
  let from = start;
  let to = end;
  while (from > 0 && !/\s/.test(text[from - 1])) from -= 1;
  while (to < text.length && !/\s/.test(text[to])) to += 1;
  return text.slice(from, to);
}

/**
 * True for text that contains a credential-shaped value (key headers, credentialed URLs, long encoded runs, known token prefixes).
 * `pathTolerant` (opt-in, used only for custom instructions) makes the long-run rule skip a run whose whole
 * whitespace-delimited token is path-shaped; every other rule still runs on the full text.
 */
export function looksSecretLikeValue(text: string, { pathTolerant = false }: { pathTolerant?: boolean } = {}) {
  if (VALUE_RULES.some((rule) => rule.test(text))) return true;
  for (const match of text.matchAll(BASE64_RUN)) {
    const [run] = match;
    if (!(/[0-9]/.test(run) && /[A-Za-z]/.test(run))) continue;
    if (pathTolerant && isPathShapedToken(tokenAround(text, match.index, match.index + run.length))) continue;
    return true;
  }
  return false;
}

const ASSIGNMENT_NAME = '(?:secret|password|passwd|passphrase|pwd|credential|(?:api|access|private)[ _-]?key|auth[_-]?token|connection[ _-]?string|dsn)';
export const ASSIGNMENT = new RegExp(`${ASSIGNMENT_NAME}[A-Za-z0-9_-]*["'\`]?\\s*[:=]\\s*\\S`, 'i');
const SPOKEN = new RegExp(`${ASSIGNMENT_NAME}[A-Za-z0-9_-]*["'\`]?\\s+(?:is|was|are)\\s+(\\S+)`, 'gi');
const ENV_FILE = new RegExp(`${START}\\.env\\b`, 'i');

/** True for a secret-like name assigned a value (`name: value`, `name = value`, `name is s3cret!`) or a `.env` file reference. */
export function hasSecretAssignment(text: string) {
  if (ASSIGNMENT.test(text) || ENV_FILE.test(text)) return true;
  for (const [, value] of text.matchAll(SPOKEN)) {
    if (value.length >= 6 && /[0-9_\-+/=@#$%!]/.test(value)) return true;
  }
  return false;
}
