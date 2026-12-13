import assert from 'node:assert/strict';
import test from 'node:test';
import { blockSearchText, filterBlocks, matchesTag } from '../src/lib/block-filter.ts';

function block(overrides) {
  return {
    componentId: overrides.slug,
    namespace: 'local',
    displayName: overrides.slug,
    category: 'misc',
    tags: [],
    bucket: null,
    entryPoint: null,
    revisionId: 'r1',
    hasDemo: false,
    ...overrides,
  };
}

const heroCard = block({ slug: 'hero-card', displayName: 'Dark Hero Card', tags: ['hero'] });
const heroLight = block({ slug: 'hero-light', displayName: 'Light Panel', tags: ['hero', 'panel'] });
const heroBanner = block({ slug: 'hero-banner', displayName: 'Hero Banner', tags: ['marketing'] });
const darkMenu = block({ slug: 'dark-menu', displayName: 'Dark Menu', tags: ['menu'] });
const heroic = block({ slug: 'heroic', displayName: 'Heroic', tags: ['heroic'] });
const untagged = block({ slug: 'plain', displayName: 'Plain', tags: [] });
const all = [heroCard, heroLight, heroBanner, darkMenu, heroic, untagged];

test('F1: a block tagged hero matches the tag hero', () => {
  assert.equal(matchesTag(heroCard, 'hero'), true);
  assert.deepEqual(filterBlocks(all, { query: '', tag: 'hero' }), [heroCard, heroLight]);
});

test('F2: a block whose name contains the tag word but lacks the tag is excluded', () => {
  assert.equal(matchesTag(heroBanner, 'hero'), false);
  assert.ok(!filterBlocks(all, { query: '', tag: 'hero' }).includes(heroBanner));
});

test('F3: a tag plus a text query intersect', () => {
  assert.deepEqual(filterBlocks(all, { query: 'dark', tag: 'hero' }), [heroCard]);
});

test('F4: clearing the tag keeps exactly the query-only result', () => {
  const queryOnly = all.filter((entry) => blockSearchText(entry).toLowerCase().includes('dark'));
  assert.deepEqual(filterBlocks(all, { query: 'dark', tag: undefined }), queryOnly);
  assert.deepEqual(filterBlocks(all, { query: 'dark' }), [heroCard, darkMenu]);
});

test('F5: tag matching is case-insensitive', () => {
  assert.equal(matchesTag(heroCard, 'Hero'), true);
  assert.equal(matchesTag(block({ slug: 'x', tags: ['HERO'] }), 'hero'), true);
});

test('F6: tag matching is exact, not substring', () => {
  assert.equal(matchesTag(heroic, 'hero'), false);
  assert.equal(matchesTag(heroCard, 'her'), false);
});

test('F7: a block with no tags is excluded under any tag filter', () => {
  assert.equal(matchesTag(untagged, 'hero'), false);
  assert.ok(!filterBlocks(all, { query: '', tag: 'plain' }).includes(untagged));
});

test('F8: no tag and an empty query return every block unchanged', () => {
  assert.equal(filterBlocks(all, { query: '' }), all);
  assert.equal(filterBlocks(all, { query: '   ', tag: '' }), all);
});

test('F9: blockSearchText output is identical to the pre-move implementation', () => {
  const sample = block({
    slug: 'hero-banner', displayName: 'Hero Banner', category: 'marketing',
    namespace: '21st', bucket: null, tags: ['hero', 'kokonut'],
  });
  assert.equal(blockSearchText(sample), 'hero-banner Hero Banner marketing  Arkitect hero kokonut hero Arkitect');
  const bucketed = block({ slug: 'a', displayName: 'A', category: 'c', namespace: 'local', bucket: 'brick', tags: [] });
  assert.equal(blockSearchText(bucketed), 'a A c brick local');
});
