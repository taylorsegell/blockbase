import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { get } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { importSource, inspectProject, rebuildIndex } from '@blockbase/core';
import { startAgentHost } from '../dist/agent-host.js';

async function fixture(t, env, withDestination = false) {
  const root = await mkdtemp(join(tmpdir(), 'blockbase-host-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = join(root, 'workspace');
  await mkdir(workspace);
  const source = join(root, 'FixtureCard.tsx');
  const catalogRoot = join(root, 'catalog');
  const literal = 'cobalt-lantern-7421';
  await writeFile(source, `export function FixtureCard() { return <div>${literal}</div>; }\n`);
  const imported = await importSource(source, { catalogRoot, namespace: 'fixture', slug: 'fixture-card', name: 'Fixture Card' });
  await rebuildIndex({ catalogRoot });

  const project = join(root, 'destination');
  if (withDestination) {
    await mkdir(join(project, 'src/components'), { recursive: true });
    await writeFile(join(project, 'package.json'), JSON.stringify({
      packageManager: 'npm@11.6.2', dependencies: { react: '^19.0.0' }, scripts: { build: 'node --check check.mjs' },
    }));
    await writeFile(join(project, 'check.mjs'), 'export const valid = true;\n');
  }
  const otherProject = join(root, 'other-project');
  if (withDestination === 'multiple') {
    await mkdir(join(otherProject, 'src/components'), { recursive: true });
    await writeFile(join(otherProject, 'package.json'), JSON.stringify({ dependencies: { react: '^19.0.0' } }));
    await writeFile(join(otherProject, 'src/index.css'), ':root { --color-ridge: #aa12fe; }\n');
    await writeFile(join(project, '.env'), 'API_KEY=SYNTHETIC_ENV_SECRET');
    await writeFile(join(project, 'src/index.css'), ':root {\n  --color-coast: #2868ac;\n  --api-key: #aa1234;\n  --color-note: "SYNTHETIC_CSS_SECRET";\n}\n');
    const outside = join(root, 'outside-attachment.css');
    await writeFile(outside, ':root { --outside-color: #cafe12; }');
    await symlink(outside, join(project, 'src/globals.css'));
    const outsideDir = join(root, 'outside-dir');
    await mkdir(outsideDir);
    await writeFile(join(outsideDir, 'globals.css'), ':root { --redirected-color: #cafe00; }');
    await symlink(outsideDir, join(project, 'app'));

    await mkdir(join(project, '.blockbase'));
    await writeFile(join(project, '.blockbase/project.json'), JSON.stringify({ conventions: { componentDirectory: '../outside-attachment' } }));
  }
  const host = await startAgentHost({
    catalogRoot, workspace,
    ...(withDestination === 'multiple' ? { destinations: [
      { id: 'test-project', label: 'Test project', path: project },
      { id: 'other-project', label: 'Other project', path: otherProject },
    ] } : withDestination ? { destination: { id: 'test-project', label: 'Test project', path: project, checks: ['npm run build'] } } : {}),
    adapter: {
      id: 'fixture', command: process.execPath,
      args: [fileURLToPath(new URL('./fixtures/agent-adapter.mjs', import.meta.url))],
      env,
    },
  });
  t.after(() => host.close());

  const call = (path, { method = 'GET', token = host.token, headers = {}, body } = {}) =>
    fetch(`${host.url}/api/agent/v1/sessions${path}`, {
      method, signal: AbortSignal.timeout(8000),
      headers: { Authorization: `Bearer ${token}`, ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  return { call, literal, url: host.url, catalogRoot, workspace, source, imported, project };
}

async function* streamEvents(response) {
  assert.equal(response.status, 200);
  let buffer = '';
  for await (const text of response.body.pipeThrough(new TextDecoderStream())) {
    buffer += text;
    let end;
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      const frame = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const data = frame.split('\n').find((line) => line.startsWith('data: '));
      if (data) yield JSON.parse(data.slice(6));
    }
  }
}

async function readTurn(events, turnId) {
  const seen = [];
  for (;;) {
    const { done, value } = await events.next();
    assert.equal(done, false, 'stream closed before the terminal event');
    assert.equal(value.turnId, turnId);
    seen.push(value);
    if (value.type === 'turn.finished') return seen;
  }
}

test('loopback client retrieves real catalog data, cancels and recovers, replays events, and sees disconnect', { timeout: 20_000 }, async (t) => {
  const { call, literal, url, catalogRoot, workspace } = await fixture(t);
  const create = (options = {}) => call('', { method: 'POST', body: { adapterId: 'fixture' }, ...options });
  assert.equal((await create({ token: 'wrong' })).status, 401);
  assert.equal((await create({ headers: { Origin: 'http://external.example' } })).status, 403);
  const hostStatus = await new Promise((resolve, reject) => {
    get(url, { headers: { Host: 'external.example' } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    }).once('error', reject);
  });
  assert.equal(hostStatus, 403);
  const denied = await create({ body: { adapterId: 'missing' } });
  assert.equal(denied.status, 422);
  assert.equal((await denied.json()).error.code, 'unsupported_capability');

  const created = await create();
  assert.equal(created.status, 201);
  const { sessionId, token, capabilities } = await created.json();
  assert.equal(capabilities.protocolVersion, 1);
  assert.deepEqual(capabilities.readTools, ['search_components', 'get_component', 'get_component_package']);
  const path = `/${sessionId}`;
  assert.equal((await call(`${path}/events`)).status, 401);
  const open = (headers) => call(`${path}/events`, { token, headers });
  const post = (suffix, body) => call(path + suffix, { method: 'POST', token, body });
  const prompt = async (clientTurnId, text) => {
    const response = await post('/turns', { clientTurnId, text });
    assert.equal(response.status, 202);
    return (await response.json()).turnId;
  };

  async function snapshot(root) {
    // SQLite reads may create transient reader coordination files.
    const entries = await readdir(root, { recursive: true, withFileTypes: true });
    const files = entries.filter((entry) => entry.isFile() && entry.name !== 'index.sqlite-shm' && entry.name !== 'index.sqlite-wal')
      .map((entry) => join(entry.parentPath, entry.name)).sort();
    return Promise.all(files.map(async (file) => [file, createHash('sha256').update(await readFile(file)).digest('hex')]));
  }
  const roots = [catalogRoot, workspace];
  const before = await Promise.all(roots.map(snapshot));
  const events = streamEvents(await open());
  const first = await prompt('first', 'Fixture Card');
  const answer = await readTurn(events, first);
  const finished = answer.filter(({ type }) => type === 'tool.finished');
  assert.deepEqual(finished.map(({ payload }) => payload.result.kind), ['search', 'component', 'component']);
  assert.deepEqual(answer[0].payload.input, { query: 'Fixture Card' });
  const [matched] = finished[0].payload.result.matches;
  assert.equal(matched.componentId, 'cmp_fixture_fixture-card');
  assert.deepEqual(finished[1].payload.result.match, matched);
  assert.equal(finished[1].payload.result.category, 'imported');
  assert.equal(finished[2].payload.status, 'completed');
  const toolEvents = JSON.stringify(answer.filter(({ type }) => type.startsWith('tool.')));
  for (const value of [catalogRoot, '/bogus', literal, 'provenance', 'packagePath']) assert(!toolEvents.includes(value), value);
  assert(answer.find(({ type }) => type === 'message.delta').payload.text.includes(literal));
  assert.equal(answer.at(-1).payload.reason, 'completed');

  const errors = await readTurn(events, await prompt('errors', 'evidence-errors'));
  const outcomes = errors.filter(({ type }) => type === 'tool.finished').map(({ payload }) => payload.result);
  assert.deepEqual(outcomes[0], { kind: 'search', matches: [], total: 0 });
  assert.match(outcomes[1].message, /revision was not found/);
  assert.equal(outcomes[2].kind, 'error');
  assert.match(outcomes[3].message, /denied permission/);
  assert.deepEqual(await Promise.all(roots.map(snapshot)), before);
  assert.equal(await prompt('first', 'Fixture Card'), first);
  assert.equal((await post('/turns', { clientTurnId: 'first', text: 'different' })).status, 409);

  const waiting = await prompt('second', 'wait');
  const waitingEvent = (await events.next()).value;
  assert.equal(waitingEvent.payload.text, 'waiting');
  assert.equal((await post('/turns', { clientTurnId: 'busy', text: 'wait' })).status, 409);
  const cancel = `/turns/${waiting}/cancel`;
  assert.equal((await post(cancel)).status, 202);
  assert.equal((await post(cancel)).status, 202);
  assert.equal((await readTurn(events, waiting)).at(-1).payload.reason, 'cancelled');
  await events.return();

  const replayed = streamEvents(await open({ 'Last-Event-ID': String(waitingEvent.seq) }));
  const cancelled = (await replayed.next()).value;
  assert.equal(cancelled.seq, waitingEvent.seq + 1);
  assert.equal(cancelled.payload.reason, 'cancelled');
  const next = await prompt('third', 'Fixture Card');
  assert.equal((await readTurn(replayed, next)).at(-1).payload.reason, 'completed');
  const disconnect = await prompt('fourth', 'disconnect');
  assert.equal((await readTurn(replayed, disconnect)).at(-1).payload.reason, 'disconnected');
  assert.equal((await replayed.next()).done, true);
  assert.equal((await post('/turns', { clientTurnId: 'fifth', text: 'wait' })).status, 409);
  assert.equal((await call(path, { method: 'DELETE', token })).status, 204);
  assert.equal((await open()).status, 401);
});

test('loopback host rejects an incompatible ACP version', { timeout: 10_000 }, async (t) => {
  const { call } = await fixture(t, { ...process.env, TEST_PROTOCOL: '2' });
  const response = await call('', { method: 'POST', body: { adapterId: 'fixture' } });
  assert.equal(response.status, 422);
  assert.equal((await response.json()).error.code, 'unsupported_capability');
});

test('turn context pins immutable reads, follows the next selection, and rejects unavailable revisions', { timeout: 20_000 }, async (t) => {
  const { call, catalogRoot, workspace, source, imported, literal } = await fixture(t);
  const alternateSource = join(workspace, 'Alternate.tsx');
  await writeFile(source, 'export const FixtureCard = () => <div>newer fixture content</div>;\n');
  const latest = await importSource(source, { catalogRoot, namespace: 'fixture', slug: 'fixture-card' });
  await writeFile(alternateSource, 'export const Alternate = () => <div>amber alternate content</div>;\n');
  const alternate = await importSource(alternateSource, { catalogRoot, namespace: 'fixture', slug: 'alternate' });
  const host = await call('', { method: 'POST', body: { adapterId: 'fixture' } });
  assert.equal(host.status, 201);
  const { sessionId, token } = await host.json();
  const path = `/${sessionId}`;
  const post = (clientTurnId, context, text = 'read-selected') => call(path + '/turns', {
    method: 'POST', token, body: { clientTurnId, text, context },
  });
  const open = () => call(path + '/events', { token });
  const events = streamEvents(await open());
  const context = (result) => ({
    view: 'block', block: { componentId: result.manifest.componentId, revisionId: result.revisionId },
  });
  const firstContext = { ...context(imported), details: { theme: 'blocks-dark', preview: 'component' } };

  const first = await post('first', firstContext);
  assert.equal(first.status, 202);
  const { turnId } = await first.json();
  const firstEvents = await readTurn(events, turnId);
  assert.equal(firstEvents[0].type, 'turn.context');
  assert.deepEqual(firstEvents[0].payload.block, firstContext.block);
  assert.equal(firstEvents[0].payload.workspace, 'configured');
  assert.notEqual(imported.revisionId, latest.revisionId);
  assert.deepEqual(firstEvents.filter(({ type }) => type === 'tool.finished').map(({ payload }) => payload.result.match.revisionId),
    [imported.revisionId, imported.revisionId]);
  assert(firstEvents.find(({ type }) => type === 'message.delta').payload.text.includes(literal));

  const mismatch = await post('mismatch', firstContext, 'wrong-revision');
  assert.equal(mismatch.status, 202);
  const mismatched = await readTurn(events, (await mismatch.json()).turnId);
  assert.match(mismatched.find(({ type }) => type === 'tool.finished').payload.result.message, /pinned to a different revision/);

  const secondContext = context(alternate);
  assert.equal((await post('first', secondContext)).status, 409);
  const second = await post('second', secondContext);
  assert.equal(second.status, 202);
  const secondEvents = await readTurn(events, (await second.json()).turnId);
  assert.deepEqual(secondEvents[0].payload.block, secondContext.block);
  assert(!('workspace' in secondEvents[0].payload));
  assert(secondEvents.find(({ type }) => type === 'message.delta').payload.text.includes('amber alternate content'));

  const missing = await post('missing', { ...secondContext, block: { ...secondContext.block, revisionId: `sha256:${'0'.repeat(64)}` } });
  assert.equal(missing.status, 409);
  assert.equal((await missing.json()).error.code, 'selected_revision_unavailable');

  const original = join(alternate.revisionPath, 'original');
  await rename(original, original + '.missing');
  try {
    const missingFiles = await post('missing-files', secondContext);
    assert.equal(missingFiles.status, 409);
    assert.equal((await missingFiles.json()).error.code, 'selected_revision_unavailable');
  } finally {
    await rename(original + '.missing', original);
  }


  const empty = await post('empty', { view: 'catalog' });
  assert.equal(empty.status, 202);
  const emptyEvents = await readTurn(events, (await empty.json()).turnId);
  assert.deepEqual(emptyEvents[0].payload, { view: 'catalog' });
  assert(emptyEvents.some(({ type, payload }) => type === 'message.delta' && payload.text === 'No selected block'));
  await events.return();

  const replay = streamEvents(await open());
  assert.deepEqual(await readTurn(replay, turnId), firstEvents);
  await replay.return();
  assert.equal((await call(path, { method: 'DELETE', token })).status, 204);
});

test('adaptation review gates writes and rejects cancelled, stale, and wrong-destination approvals', { timeout: 20_000 }, async (t) => {
  const { call, imported, project } = await fixture(t, undefined, true);
  const created = await call('', { method: 'POST', body: { adapterId: 'fixture' } });
  const { sessionId, token } = await created.json();
  const base = `/${sessionId}`;
  const block = { componentId: imported.manifest.componentId, revisionId: imported.revisionId };
  const post = (path, body) => call(base + path, { token, method: 'POST', body });
  const events = streamEvents(await call(base + '/events', { token }));
  const destinationId = 'test-project';
  const action = (name, reviewId, destination = destinationId) =>
    post('/adaptation/' + name, { destinationId: destination, block, reviewId });
  async function propose(id) {
    const response = await post('/turns', { clientTurnId: id, text: 'prepare-adaptation', context: { view: 'block', block, destinationId } });
    assert.equal(response.status, 202);
    const updates = await readTurn(events, (await response.json()).turnId);
    assert(updates.some(({ type, payload }) => type === 'tool.finished' && payload.result?.kind === 'adaptation'));
    const reviewed = await action('review');
    assert.equal(reviewed.status, 200);
    return reviewed.json();
  }

  const first = await propose('first');
  const target = join(project, first.files[0].path);
  assert.match(first.files[0].after, /cobalt-lantern/);
  assert.equal(first.files[0].before, '');
  assert.deepEqual(first.checks, ['npm run build']);
  await assert.rejects(readFile(target), { code: 'ENOENT' });
  assert.equal((await action('apply', first.id, 'other-project')).status, 409);
  assert.equal((await action('cancel', first.id)).status, 200);
  assert.equal((await action('apply', first.id)).status, 409);
  await assert.rejects(readFile(target), { code: 'ENOENT' });

  const stale = await propose('stale');
  await mkdir(join(project, 'src/components/fixture-card'), { recursive: true });
  await writeFile(target, 'unrelated local content');
  assert.equal((await action('apply', stale.id)).status, 409);
  assert.equal(await readFile(target, 'utf8'), 'unrelated local content');
  await rm(target);

  const final = await propose('final');
  await assert.rejects(readFile(target), { code: 'ENOENT' });
  const applied = await action('apply', final.id);
  assert.equal(applied.status, 200);
  const result = await applied.json();
  assert.equal(result.status, 'passed');
  assert.deepEqual(result.checks, [{ command: 'npm run build', status: 'passed' }]);
  assert.equal(await readFile(target, 'utf8'), final.files[0].after);
  assert.equal((await action('apply', final.id)).status, 409);
  await events.return();
});

test('project context matches the reviewed payload and cannot cross destinations or turns', { timeout: 20_000 }, async (t) => {
  const { call, imported, project } = await fixture(t, undefined, 'multiple');
  const created = await call('', { method: 'POST', body: { adapterId: 'fixture' } });
  const { sessionId, token } = await created.json();
  const base = `/${sessionId}`;
  const block = { componentId: imported.manifest.componentId, revisionId: imported.revisionId };
  const post = (path, body) => call(base + path, { token, method: 'POST', body });
  const events = streamEvents(await call(base + '/events', { token }));
  const coast = 'test-project';
  const ridge = 'other-project';
  async function preview(destinationId) {
    const response = await post('/project-context', { destinationId });
    assert.equal(response.status, 200);
    return response.json();
  }
  const send = (clientTurnId, destinationId, projectAttachmentId) => post('/turns', {
    clientTurnId, text: 'capture-project-context',
    context: { view: 'block', block, destinationId, projectAttachmentId },
  });
  async function observed(response) {
    assert.equal(response.status, 202);
    const updates = await readTurn(events, (await response.json()).turnId);
    return JSON.parse(updates.find(({ type }) => type === 'message.delta').payload.text);
  }

  const inspected = await inspectProject(project);
  assert(!inspected.evidence.some(({ path }) => path === 'app/globals.css'));
  const first = await preview(coast);
  assert.equal(first.project.framework.name, 'react');
  assert.equal(first.project.framework.source, 'package.json');
  assert.deepEqual(first.project.tokens, [{ name: '--color-coast', value: '#2868ac', source: 'src/index.css', line: 2 }]);
  assert.equal(first.project.conventions.componentDirectory, undefined);
  const absent = ['SYNTHETIC_', '--api-key', '#aa1234', '--outside-color', '--redirected-color', 'outside-attachment', 'globals.css', project];
  assert(!absent.some((value) => JSON.stringify(first).includes(value)));
  assert.equal((await observed(await send('unattached', coast))).project, undefined);
  assert.equal((await send('expired', coast, first.id)).status, 409);

  const approved = await preview(coast);
  assert.equal((await send('wrong-destination', ridge, approved.id)).status, 409);
  const actual = await observed(await send('attached', coast, approved.id));
  assert.deepEqual(actual.project, approved.project);
  assert(!absent.some((value) => JSON.stringify(actual).includes(value)));
  assert(!JSON.stringify(actual).includes(approved.id));
  assert.equal((await send('reuse', coast, approved.id)).status, 409);

  const discarded = await preview(coast);
  const cleared = await call(base + '/project-context/' + discarded.id, { token, method: 'DELETE' });
  assert.equal(cleared.status, 200);
  assert.equal((await send('cleared', coast, discarded.id)).status, 409);
  assert.equal((await observed(await send('switched', ridge))).project, undefined);
  const newReview = await preview(ridge);
  const next = await observed(await send('new-project', ridge, newReview.id));
  assert.deepEqual(next.project.tokens.map(({ name }) => name), ['--color-ridge']);
  await events.return();
});
