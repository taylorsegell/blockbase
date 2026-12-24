import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { after } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { stableStringify } from '@blockbase/contracts';
import { countCatalogComponents, importSource, rebuildIndex } from '@blockbase/core';
import { connectAgent, SESSION_ISOLATION_META } from '../dist/agent-connection.js';
import { catalogToolResult } from '../dist/agent-tool-evidence.js';
import { createMcpServer } from '../dist/server.js';
import { snapshot } from '../../core/test/tag-catalog.mjs';
import { useTempStateEnv } from './temp-state.mjs';

after(useTempStateEnv());

// Scenarios SS1 to SS5: session isolation, trimmed scoped search, and the catalog total. Values are synthetic.
const adapter = fileURLToPath(new URL('./fixtures/agent-adapter.mjs', import.meta.url));
const SCOPED_CAP = 40_000;
const revision = (n) => `sha256:${String(n).padStart(64, '0')}`;

async function scratch(t) {
  const root = await mkdtemp(join(tmpdir(), 'blockbase-scoped-search-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function call(t, options, args) {
  const server = createMcpServer(options);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'scoped-search-test', version: '1' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  t.after(async () => { await client.close(); await server.close(); });
  const listed = await client.listTools();
  const result = await client.callTool({ name: 'search_components', arguments: args });
  return { result, tool: listed.tools.find(({ name }) => name === 'search_components') };
}

/** Fifty results whose evidence is the worst case: every field matches and sourceSymbols is enormous. */
function oversizedSearch(count = 50) {
  const huge = Array.from({ length: 4000 }, (_, i) => `symbolName${i}`).join(' ');
  const long = 'card '.repeat(400);
  return {
    schemaVersion: '1', query: 'card', catalogRevision: 'rev',
    results: Array.from({ length: count }, (_, i) => ({
      componentId: `fixture:card-${i}`, revisionId: revision(i + 1), displayName: `Card ${i}`, namespace: 'fixture', slug: `card-${i}`,
      favorite: i % 2 === 0, score: 0.5,
      evidence: [
        { field: 'sourceSymbols', value: huge, matchedTerms: ['card'] },
        { field: 'description', value: long, matchedTerms: ['card'] },
        { field: 'tags', value: long, matchedTerms: ['card'] },
        { field: 'aliases', value: long, matchedTerms: ['card'] },
        { field: 'category', value: long, matchedTerms: ['card'] },
      ],
      compatibility: { matched: [], conflicts: [] },
    })),
    selection: { status: 'needs-selection', confidenceMargin: 0.12, margin: 0 },
    recoveryActions: [],
  };
}

test('SS1 session/new carries the isolation options and only the blockbase MCP server', { timeout: 20_000 }, async (t) => {
  const root = await scratch(t);
  const dump = join(root, 'new.json');
  const agent = await connectAgent(
    { id: 'fixture', command: process.execPath, args: [adapter], env: { TEST_NEW_DUMP: dump } },
    root, root, () => undefined, () => undefined, new AbortController().signal, [], {},
  );
  t.after(() => agent.stop(true));
  const recorded = JSON.parse(await readFile(dump, 'utf8'));
  assert.deepEqual(recorded.meta, { claudeCode: { options: { settingSources: [], tools: [], strictMcpConfig: true } } });
  assert.deepEqual(recorded.meta, JSON.parse(JSON.stringify(SESSION_ISOLATION_META)));
  assert.deepEqual(recorded.servers, ['blockbase']);
});

test('SS2 a 50-result scoped search with oversized evidence stays under the cap and still parses', async (t) => {
  const root = await scratch(t);
  const raw = oversizedSearch();
  assert(stableStringify(raw).length > 1_000_000, 'the fixture really is oversized');
  const { result } = await call(t, {
    catalogRoot: root, catalogReadOnly: true,
    services: { searchComponents: async () => raw, countCatalogComponents: async () => 233 },
  }, { query: 'card', filters: { limit: 50 } });
  assert.equal(result.isError, undefined);
  const text = result.content[0].text;
  assert(text.length < SCOPED_CAP, `text is ${text.length} characters`);
  assert(JSON.stringify(result.structuredContent).length < SCOPED_CAP);
  assert.deepEqual(JSON.parse(text), result.structuredContent, 'text and structured content carry the same trimmed value');
  const first = result.structuredContent.results[0];
  assert.deepEqual(Object.keys(first).sort(), ['compatibility', 'componentId', 'displayName', 'evidence', 'favorite', 'namespace', 'revisionId', 'score', 'slug']);
  assert.equal(first.evidence.length, 3);
  assert.deepEqual(first.evidence[0], { field: 'sourceSymbols', matchedTerms: ['card'] });
  assert(first.evidence.slice(1).every(({ value }) => value.length <= 80));
  // The panel's evidence parser reads both forms of the trimmed result.
  for (const raw of [result, result.content]) {
    const parsed = catalogToolResult('search_components', raw, false);
    assert.equal(parsed.kind, 'search');
    assert.equal(parsed.total, 50);
    assert.equal(parsed.matches[0].componentId, 'fixture:card-0');
  }
});

test('SS3 non-scoped search output is unchanged and carries no catalog total', async (t) => {
  const raw = oversizedSearch(3);
  let counted = false;
  const { result, tool } = await call(t, {
    services: { searchComponents: async () => raw, countCatalogComponents: async () => { counted = true; return 1; } },
  }, { query: 'card', catalog_root: '/catalog' });
  assert.deepEqual(result.structuredContent, raw);
  assert.equal(result.content[0].text, stableStringify(raw));
  assert.equal(counted, false);
  assert.equal(tool.description, 'Search the versioned Blockbase component index.');
});

test('SS4 the scoped catalog total counts the whole catalog, not the matches', async (t) => {
  const root = await scratch(t);
  const catalogRoot = join(root, 'catalog');
  for (const [slug, body] of [['alpha-card', 'AlphaCard'], ['beta-card', 'BetaCard'], ['gamma-button', 'GammaButton']]) {
    const source = join(root, `${body}.tsx`);
    await writeFile(source, `export function ${body}() { return <div>${slug}</div>; }\n`);
    await importSource(source, { catalogRoot, namespace: 'fixture', slug, name: body });
  }
  await rebuildIndex({ catalogRoot });
  assert.equal(await countCatalogComponents(catalogRoot), 3);
  const { result, tool } = await call(t, { catalogRoot, catalogReadOnly: true }, { query: 'GammaButton' });
  assert.equal(result.isError, undefined);
  assert.equal(result.structuredContent.results.length, 1);
  assert.equal(result.structuredContent.catalogTotal, 3);
  assert.match(tool.description, /catalogTotal/);
});

test('SS5 an empty-match scoped search still reports the total', async (t) => {
  const root = await scratch(t);
  const { result } = await call(t, {
    catalogRoot: root, catalogReadOnly: true,
    services: { searchComponents: async () => ({ ...oversizedSearch(0), selection: { status: 'miss', confidenceMargin: 0.12, margin: null } }), countCatalogComponents: async () => 7 },
  }, { query: 'nothing' });
  assert.deepEqual(result.structuredContent.results, []);
  assert.equal(result.structuredContent.catalogTotal, 7);
});

// Scenarios S1 and S2: the scoped tool that proposes a catalog edit.
const PROPOSE = 'propose_component_edit';
const FIX = { path: 'AlphaCard.tsx', old_text: 'alpha text', new_text: 'beta text' };

async function editCatalog(t) {
  const root = await scratch(t);
  const catalogRoot = join(root, 'catalog');
  const source = join(root, 'AlphaCard.tsx');
  const revisions = [];
  for (const text of ['first text', 'alpha text']) {
    await writeFile(source, `export function AlphaCard() { return <div>${text}</div>; }\n`);
    revisions.push(await importSource(source, { catalogRoot, namespace: 'fixture', slug: 'alpha-card' }));
  }
  const catalogSelectionFile = join(root, 'selection.json');
  const server = createMcpServer({ catalogRoot, catalogReadOnly: true, catalogSelectionFile });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'edit-test', version: '1' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  t.after(async () => { await client.close(); await server.close(); });
  return {
    client,
    proposalFile: join(root, 'edit-proposal.json'),
    snapshot: () => snapshot(catalogRoot, { except: ['index.sqlite-shm', 'index.sqlite-wal'] }),
    select: (index) => writeFile(catalogSelectionFile, JSON.stringify(index === undefined ? null
      : { componentId: revisions[index].manifest.componentId, revisionId: revisions[index].revisionId })),
    propose: (edits = [FIX]) => client.callTool({ name: PROPOSE, arguments: { edits } }),
  };
}

test('S1 the edit tool refuses with a bare code and stores no proposal', async (t) => {
  const catalog = await editCatalog(t);
  const before = await catalog.snapshot();
  const refused = async (code, edits) => {
    const result = await catalog.propose(edits);
    assert.equal(result.isError, true);
    assert.deepEqual(result.content, [{ type: 'text', text: code }]);
    assert.notEqual(catalogToolResult(PROPOSE, result.content, true).message, 'The catalog tool failed.');
    await assert.rejects(readFile(catalog.proposalFile), { code: 'ENOENT' });
    assert.deepEqual(await catalog.snapshot(), before);
  };
  await catalog.select(undefined);
  await refused('COMPONENT_NOT_SELECTED');
  await catalog.select(0);
  await refused('EDIT_NOT_CURRENT');
  await catalog.select(1);
  await refused('EDIT_PATH_NOT_ALLOWED', [{ ...FIX, path: '../component.json' }]);
  await refused('EDIT_TEXT_NOT_MATCHED', [{ ...FIX, old_text: 'absent' }]);
  const { env } = process;
  env.BLOCKBASE_HISTORY = 'off';
  try {
    await refused('EDIT_HISTORY_UNAVAILABLE');
  } finally {
    delete env.BLOCKBASE_HISTORY;
  }
});

test('S2 the edit tool exists only in scoped mode, takes no component and writes nothing to the catalog', async (t) => {
  const catalog = await editCatalog(t);
  const before = await catalog.snapshot();
  await catalog.select(1);
  const tool = (await catalog.client.listTools()).tools.find(({ name }) => name === PROPOSE);
  assert.deepEqual(Object.keys(tool.inputSchema.properties), ['edits']);
  const { structuredContent } = await catalog.propose();
  assert.deepEqual(structuredContent, { proposalId: structuredContent.proposalId, fileCount: 1, requiresApproval: true });
  assert.deepEqual(JSON.parse(await readFile(catalog.proposalFile, 'utf8')), { proposalId: structuredContent.proposalId, edits: [FIX] });
  assert.deepEqual(await catalog.snapshot(), before);

  for (const options of [{}, { catalogRoot: tmpdir(), catalogReadOnly: true }]) {
    const server = createMcpServer(options);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'edit-test', version: '1' });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    t.after(async () => { await client.close(); await server.close(); });
    assert(!(await client.listTools()).tools.some(({ name }) => name === PROPOSE));
  }
});
