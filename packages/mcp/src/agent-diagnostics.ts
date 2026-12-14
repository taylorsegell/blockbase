// Host-side diagnostics for one adapter start: a bounded stderr tail and a redacted plain-text block.
// Nothing here is sent to the browser before `redactDiagnostics` has run over the whole block.
import { ASSIGNMENT, BASE64_RUN, VALUE_RULES } from './secret-like.js';

export const DIAGNOSTICS_LIMITS = { rawTailBytes: 16 * 1024, tailChars: 8 * 1024 } as const;
const REDACTED = '<redacted>';
/** Exact values shorter than this are not replaced (an `adapter.env` value like `1` would garble the block). */
export const MIN_SECRET_LENGTH = 8;

export type RedactionInput = {
  /** Exact values to remove: the saved key, the host's `ANTHROPIC_API_KEY`, and `adapter.env` values. */
  secrets?: (string | undefined)[];
  home?: string;
  stateDir?: string;
  workspace?: string;
};

/** A raw byte-bounded tail of adapter stderr. It keeps the newest 16 KiB and is never forwarded. */
export function createTail(limit: number = DIAGNOSTICS_LIMITS.rawTailBytes) {
  let text = '';
  return {
    push(chunk: Buffer | string) {
      text += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      if (text.length > limit) text = text.slice(text.length - limit);
    },
    read: () => text,
  };
}

const globalRules = [...VALUE_RULES, ASSIGNMENT].map((rule) => new RegExp(rule.source, rule.flags.includes('g') ? rule.flags : rule.flags + 'g'));

const KEYWORD = String.raw`(?:secret|password|passwd|pwd|token|api[_-]?key|access[_-]?key|private[_-]?key|credential|auth)`;
// Every quantifier is bounded or stands alone before a different class, so each rule runs in linear time
// per start position over a line of at most `PATTERN_LINE_LIMIT` characters.
const NAME = String.raw`${KEYWORD}[A-Za-z0-9_.-]{0,64}`;
const SEPARATOR = String.raw`["']?[ \t]{0,8}[:=][ \t]{0,8}`;
/** Pattern rules skip a longer line; exact-match redaction of known values still covers it. */
export const PATTERN_LINE_LIMIT = 2048;

/** A PEM private key block, through its END line or the end of the text (runs over the whole text). */
const PEM_BLOCK = /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]{0,40}-----|$)/g;

/**
 * Diagnostics-only replacement rules, applied per line. Each consumes the WHOLE value, unlike the detection
 * rules in `secret-like.ts`, whose matches only need to prove a secret is present. Detection callers are
 * unchanged. A value that is already `<redacted>` is never consumed again, so redaction is idempotent.
 */
const WHOLE_VALUE_RULES: [RegExp, (...match: string[]) => string][] = [
  // `Authorization:` (or `Proxy-Authorization:`) to the end of the line.
  [/((?:proxy-)?authorization)([ \t]{0,8}[:=][ \t]{0,8})(?![ \t]*<redacted>$)[^\r\n]+/gi, (_all, name, separator) => `${name}${separator}${REDACTED}`],
  // Quoted value: consumed to the closing quote, and the quotes are kept.
  [new RegExp(String.raw`(${NAME})(${SEPARATOR})(["'])(?!<redacted>\3)[^"'\r\n]*\3`, 'gi'), (_all, name, separator, quote) => `${name}${separator}${quote}${REDACTED}${quote}`],
  // Unquoted value: stops only at whitespace and at `&` (a URL query).
  [new RegExp(String.raw`(${NAME})(${SEPARATOR})(?!<redacted>|["'])[^\s&]+`, 'gi'), (_all, name, separator) => `${name}${separator}${REDACTED}`],
  // The spoken form: "password is hunter2!".
  [/(\b(?:secret|password|passwd|token|api key|key)[ \t]{1,8}(?:is|was|=)[ \t]{1,8})(?!<redacted>)\S+/gi, (_all, lead) => `${lead}${REDACTED}`],
];

/** A label the whole-value rules left in front of a placeholder; the detection rules must not touch it. */
const KEPT_LABEL = new RegExp(String.raw`(?:(?:proxy-)?authorization|${NAME})${SEPARATOR}["']?$`, 'i');

function redactLine(line: string) {
  let value = line;
  for (const [rule, replace] of WHOLE_VALUE_RULES) value = value.replace(rule, replace as (substring: string, ...args: unknown[]) => string);
  // The detection rules run only on the text between placeholders, so no rule re-matches `<redacted>`.
  return value.split(REDACTED).map((segment) => {
    const label = KEPT_LABEL.exec(segment);
    const kept = label ? segment.slice(label.index) : '';
    let part = label ? segment.slice(0, label.index) : segment;
    for (const rule of globalRules) part = part.replace(rule, REDACTED);
    return part.replace(new RegExp(BASE64_RUN.source, 'g'), (run) => /[0-9]/.test(run) && /[A-Za-z]/.test(run) ? REDACTED : run) + kept;
  }).join(REDACTED);
}

const SECRET_NAME = /TOKEN|KEY|SECRET|PASSWORD|PASSWD|CREDENTIAL/i;

/**
 * Values of environment variables whose NAMES look secret (for example `CLAUDE_CODE_OAUTH_TOKEN` or
 * `ANTHROPIC_AUTH_TOKEN`), for exact-match redaction. Short values are dropped by `MIN_SECRET_LENGTH`.
 */
export function secretEnvironmentValues(environment: Record<string, string | undefined>) {
  return Object.entries(environment).filter(([name, value]) => SECRET_NAME.test(name) && typeof value === 'string').map(([, value]) => value as string);
}

/**
 * Replaces exact secret values, secret-like patterns and local paths with fixed placeholders. Exact values
 * are removed everywhere; pattern rules run per line and skip a line longer than `PATTERN_LINE_LIMIT`.
 */
export function redactDiagnostics(text: string, { secrets = [], home, stateDir, workspace }: RedactionInput = {}) {
  let value = text;
  const exact = [...new Set(secrets.filter((secret): secret is string => typeof secret === 'string' && secret.length >= MIN_SECRET_LENGTH))]
    .sort((a, b) => b.length - a.length);
  for (const secret of exact) value = value.split(secret).join(REDACTED);
  value = value.replace(PEM_BLOCK, REDACTED);
  value = value.split('\n').map((line) => line.length > PATTERN_LINE_LIMIT ? line : redactLine(line)).join('\n');
  // Longest path first, so a workspace or state directory under the home directory keeps its own placeholder.
  const paths: [string, string][] = [];
  for (const [path, placeholder] of [[workspace, '<workspace>'], [stateDir, '<state>'], [home, '~']] as const) {
    if (path && path.length > 1) paths.push([path, placeholder]);
  }
  paths.sort((a, b) => b[0].length - a[0].length);
  for (const [path, placeholder] of paths) value = value.split(path).join(placeholder);
  return value;
}

/** Redacts the whole raw tail first, then keeps the last 8 KiB starting at a line boundary. */
export function redactedTail(raw: string, input: RedactionInput, limit: number = DIAGNOSTICS_LIMITS.tailChars) {
  const redacted = redactDiagnostics(raw, input);
  if (redacted.length <= limit) return redacted;
  const cut = redacted.slice(redacted.length - limit);
  const newline = cut.indexOf('\n');
  return newline >= 0 ? cut.slice(newline + 1) : cut;
}

export type DiagnosticsInput = {
  command: string;
  args: string[];
  envNames: string[];
  adapterVersion?: string;
  protocolVersion?: number;
  capabilities?: string;
  reason?: string;
  outcome: 'ready' | 'failed';
  stderr: string;
};

/** The plain-text diagnostics block. The redactor runs over the WHOLE assembled block, not only the tail. */
export function buildDiagnostics(input: DiagnosticsInput, redaction: RedactionInput) {
  const lines = [
    `Outcome: ${input.outcome}${input.reason ? ` (${input.reason})` : ''}`,
    `Command: ${[input.command, ...input.args].join(' ')}`,
    `Environment variable names: ${[...input.envNames].sort().join(', ') || '(none)'}`,
    `Adapter version: ${input.adapterVersion ?? 'unknown'}`,
    `Protocol version: ${input.protocolVersion ?? 'unknown'}`,
    `Capabilities: ${input.capabilities ?? 'unknown'}`,
    'Adapter stderr (last lines, redacted):',
    redactedTail(input.stderr, redaction) || '(empty)',
  ];
  return redactDiagnostics(lines.join('\n'), redaction);
}
