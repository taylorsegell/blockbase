import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { buildDiagnostics, createTail, redactDiagnostics, redactedTail, secretEnvironmentValues, DIAGNOSTICS_LIMITS } from '../dist/agent-diagnostics.js';

// Diagnostics scenarios DG1 to DG9. Every secret here is a synthetic marker generated at run time.
const marker = () => `bb-marker-${randomBytes(12).toString('hex')}`;
const base = (stderr) => ({ command: 'node', args: ['adapter.mjs'], envNames: ['PATH', 'HOME'], outcome: 'failed', reason: 'unknown', stderr });

test('DG1 an exact secret value is replaced everywhere it appears', () => {
  const key = marker();
  const text = redactDiagnostics(`starting with ${key}\nretry ${key}`, { secrets: [key] });
  assert(!text.includes(key));
  assert(!text.includes(key.slice(-6)));
  assert.equal(text.split('<redacted>').length, 3);
});

test('DG2 a key split across two stderr chunks is removed from the tail', () => {
  const key = marker();
  const tail = createTail();
  tail.push(`error: bad ${key.slice(0, 10)}`);
  tail.push(Buffer.from(`${key.slice(10)} rejected\n`));
  const block = buildDiagnostics(base(tail.read()), { secrets: [key] });
  assert(!block.includes(key));
  assert(!block.includes(key.slice(10)));
});

test('DG3 secret-like patterns from the preference cases are redacted', () => {
  const values = [
    'sk-SYNTHETICabcdefgh12345678',
    'ghp_SYNTHETIC0123456789abcdef',
    '-----BEGIN PRIVATE KEY',
    'https://admin:synthetic99@',
    '0123456789abcdef0123456789abcdef01234567',
    'AIzaSySYNTHETIC0123456789abcdefghijk',
    'sk_live_SYNTHETIC12345',
    'xoxb-SYNTHETIC-1234',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJzeW50aGV0aWMifQ.c3ludGhldGljc2ln',
    'Bearer SYNTHETICtoken123',
  ];
  for (const value of values) {
    const text = redactDiagnostics(`line before ${value} after`);
    assert(!text.includes(value), `expected ${value.slice(0, 8)} to be redacted`);
  }
  assert(!redactDiagnostics('password: hunter2').includes('hunter2'));
  assert(!redactDiagnostics('api_key=abc123').includes('abc123'));
});

test('DG3b whole-value redaction leaves no tail of any value behind', () => {
  const cases = [
    ['password=hunter2hunter2 next', ['hunter2', 'unter2']],
    ['API_KEY: abcdefgh1234 next', ['abcdefgh1234', 'bcdefgh1234', '1234']],
    ['Authorization: Basic dXNlcjpwYXNz\nnext line', ['dXNlcjpwYXNz', 'Basic']],
    ['the password is hunter2! ok', ['hunter2']],
    ['"client_secret": "synthetic value here" ok', ['synthetic value here', 'value here']],
  ];
  for (const [input, leaks] of cases) {
    const text = redactDiagnostics(input);
    for (const leak of leaks) assert(!text.includes(leak), `${leak} survived in ${text}`);
    assert.match(text, /<redacted>/);
  }
  assert.match(redactDiagnostics('Authorization: Basic dXNlcjpwYXNz\nnext line'), /\nnext line$/, 'only the header line goes');
  // Exact, readable output: the label stays and no rule re-matches the placeholder.
  const exact = [
    ['password=hunter2hunter2', 'password=<redacted>'],
    ['API_KEY: abcdefgh1234', 'API_KEY: <redacted>'],
    ['Authorization: Basic dXNlcjpwYXNz', 'Authorization: <redacted>'],
  ];
  for (const [input, output] of exact) {
    assert.equal(redactDiagnostics(input), output);
    assert.equal(redactDiagnostics(redactDiagnostics(input)), output, 'redaction is idempotent');
  }
  for (const [input] of cases) assert.equal(redactDiagnostics(redactDiagnostics(input)), redactDiagnostics(input), 'idempotent');
});

test('DG3c a PEM private key block is removed through its END line, or to the end without one', () => {
  const body = 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7SYNTHETIC';
  const closed = redactDiagnostics(`before\n-----BEGIN PRIVATE KEY-----\n${body}\nmoreBodyLine42\n-----END PRIVATE KEY-----\nafter`);
  for (const leak of [body, 'moreBodyLine42', 'END PRIVATE KEY']) assert(!closed.includes(leak), leak);
  assert(closed.startsWith('before\n') && closed.endsWith('\nafter'));
  const open = redactDiagnostics(`before\n-----BEGIN RSA PRIVATE KEY-----\n${body}\ntrailingLine99`);
  for (const leak of [body, 'trailingLine99']) assert(!open.includes(leak), leak);
});

test('DG3d values of secret-named environment variables are removed by exact match; short ones are left', () => {
  const value = randomBytes(18).toString('base64url').replace(/[0-9]/g, 'q');
  const environment = { CLAUDE_CODE_OAUTH_TOKEN: value, ANTHROPIC_AUTH_TOKEN: `${value}x`, MY_SECRET: 'short', PATH: '/usr/bin' };
  const secrets = secretEnvironmentValues(environment);
  assert(secrets.includes(value) && !secrets.includes('/usr/bin'));
  const text = redactDiagnostics(`using ${value} then ${value}x; mode short; path /usr/bin`, { secrets });
  assert(!text.includes(value));
  assert(text.includes('short') && text.includes('/usr/bin'));
});

test('DG4 home, state directory and workspace paths become placeholders', () => {
  const home = '/Users/someone';
  const stateDir = '/Users/someone/Library/state';
  const workspace = '/Users/someone/work/project';
  const text = redactDiagnostics(`a ${stateDir}/x b ${workspace}/y c ${home}/z`, { home, stateDir, workspace });
  assert.equal(text, 'a <state>/x b <workspace>/y c ~/z');
});

test('DG5 the raw tail is bounded and the redacted tail is at most 8 KiB starting at a line', () => {
  const tail = createTail();
  for (let index = 0; index < 2000; index += 1) tail.push(`line ${index} of adapter output\n`);
  assert(tail.read().length <= DIAGNOSTICS_LIMITS.rawTailBytes);
  const cut = redactedTail(tail.read(), {});
  assert(cut.length <= DIAGNOSTICS_LIMITS.tailChars);
  assert.match(cut, /^line \d+ of adapter output\n/);
  assert(cut.endsWith('line 1999 of adapter output\n'));
});

test('DG6 the builder lists environment variable names and never a value', () => {
  const value = marker();
  const block = buildDiagnostics({ ...base(''), envNames: ['ZED', 'ANTHROPIC_API_KEY', 'PATH'] }, { secrets: [value] });
  assert.match(block, /Environment variable names: ANTHROPIC_API_KEY, PATH, ZED/);
  assert(!block.includes(value));
  assert.match(block, /Outcome: failed \(unknown\)/);
});

test('DG7 a key straddling the 8 KiB cut is fully removed', () => {
  const key = marker();
  const filler = 'x'.repeat(39) + '\n';
  const prefix = filler.repeat(Math.ceil(DIAGNOSTICS_LIMITS.tailChars / filler.length));
  // The key sits where a cut after only the last 8 KiB would split it.
  const raw = prefix + `${key}\n` + filler.repeat(Math.floor(DIAGNOSTICS_LIMITS.tailChars / filler.length) - 1);
  const cut = redactedTail(raw, { secrets: [key] });
  for (let size = 4; size <= key.length; size += 1) assert(!cut.includes(key.slice(-size)), `suffix of ${size} left`);
  const block = buildDiagnostics(base(raw), { secrets: [key] });
  assert(!block.includes(key.slice(-6)));
});

test('DG8 a pass-through key that matches no secret pattern is removed', () => {
  const key = 'plainword plainer';
  const block = buildDiagnostics(base(`auth failed for ${key}`), { secrets: [key] });
  assert(!block.includes(key));
});

test('DG9 an adapter.env value is removed, also from the command line', () => {
  const value = `cfg-${randomBytes(6).toString('hex')}`;
  const block = buildDiagnostics({ ...base(`using ${value}`), args: ['--token', value] }, { secrets: [value, 'x'] });
  assert(!block.includes(value));
  assert(block.includes('--token'));
});

test('DG10 redaction of 16 KiB keyword-dense text is linear: each case well under one second', () => {
  const size = 16 * 1024;
  const fill = (unit) => unit.repeat(Math.ceil(size / unit.length)).slice(0, size);
  const lines = (unit) => Array.from({ length: 8 }, () => unit.repeat(Math.ceil(2000 / unit.length)).slice(0, 2000)).join('\n');
  for (const unit of ['auth', 'password', 'key=', 'a', 'auth password= token: key is api_key="x" ']) {
    for (const text of [fill(unit), lines(unit)]) {
      const started = performance.now();
      redactDiagnostics(text);
      redactDiagnostics(text);
      const elapsed = performance.now() - started;
      assert(elapsed < 1000, `${JSON.stringify(unit)} took ${Math.round(elapsed)} ms`);
    }
  }
});

test('DG11 values end at whitespace (or & in a query), quotes are kept, and a second pass changes nothing', () => {
  const exact = [
    ['password: a,b;c', 'password: <redacted>'],
    ['{"apiKey":"abcdefghijkl"}', '{"apiKey":"<redacted>"}'],
    ["{'client_secret': 'synthetic value'}", "{'client_secret': '<redacted>'}"],
    ['https://x.example/cb?token=abc123def&next=1', 'https://x.example/cb?token=<redacted>&next=1'],
    ['password=hunter2hunter2', 'password=<redacted>'],
    ['API_KEY: abcdefgh1234', 'API_KEY: <redacted>'],
    ['Authorization: Basic dXNlcjpwYXNz', 'Authorization: <redacted>'],
  ];
  for (const [input, output] of exact) {
    assert.equal(redactDiagnostics(input), output);
    assert.equal(redactDiagnostics(output), output, `idempotent for ${output}`);
  }
});

test('DG12 a line over the pattern limit skips pattern rules, but a known key on it is still removed', () => {
  const key = marker();
  const long = `${'x'.repeat(3000)} ${key} password=visible`;
  const text = redactDiagnostics(long, { secrets: [key] });
  assert(!text.includes(key));
  assert(text.includes('<redacted>'));
});
