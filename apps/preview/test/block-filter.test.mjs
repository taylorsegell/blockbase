import assert from 'node:assert/strict';
import test from 'node:test';
import { blockSearchText, filterBlocks, matchesTag } from '../src/lib/block-filter.ts';

function block(overrides) {
  return {
    slug: 'card',
    displayName: 'Card',
    category: 'layout',
    bucket: 'brick',
    namespace: 'acme',
    tags: [],
    ...overrides,
  };
}

const heroTagged = block({ slug: 'hero-dark', displayName: 'Dark Hero', tags: ['hero'] });
const heroLight = block({ slug: 'hero-light', displayName: 'Light Hero', tags: ['hero', 'light'] });
const nameOnly = block({ slug: 'hero-banner', displayName: 'Hero Banner', tags: ['marketing'] });
const darkCard = block({ slug: 'dark-card', displayName: 'Dark Card', tags: ['card'] });
const untagged = block({ slug: 'plain', displayName: 'Plain', tags: [] });
const blocks = [heroTagged, heroLight, nameOnly, darkCard, untagged];

test('F1 a block tagged hero matches the hero tag', () => {
  assert.equal(matchesTag(heroTagged, 'hero'), true);
  assert.deepEqual(filterBlocks(blocks, { query: '', tag: 'hero' }), [heroTagged, heroLight]);
});

test('F2 should exclude a block whose name contains the tag word but lacks the tag', () => {
  assert.equal(matchesTag(nameOnly, 'hero'), false);
  assert.ok(!filterBlocks(blocks, { query: '', tag: 'hero' }).includes(nameOnly));
});

test('F3 a tag plus a query intersect', () => {
  assert.deepEqual(filterBlocks(blocks, { query: 'dark', tag: 'hero' }), [heroTagged]);
});

test('F4 clearing the tag returns exactly the query-only result', () => {
  const queryOnly = blocks.filter((entry) => blockSearchText(entry).toLowerCase().includes('dark'));
  assert.deepEqual(filterBlocks(blocks, { query: 'dark', tag: undefined }), queryOnly);
  assert.deepEqual(filterBlocks(blocks, { query: 'dark' }), [heroTagged, darkCard]);
});

test('F5 tag matching is case-insensitive', () => {
  assert.equal(matchesTag(heroTagged, 'Hero'), true);
  assert.equal(matchesTag(block({ tags: ['HERO'] }), 'hero'), true);
});

test('F6 tag matching is exact, not a substring match', () => {
  assert.equal(matchesTag(heroTagged, 'her'), false);
  assert.equal(matchesTag(block({ tags: ['heroic'] }), 'hero'), false);
});

test('F7 a block with no tags is excluded under any tag filter', () => {
  assert.equal(matchesTag(untagged, 'hero'), false);
  assert.ok(!filterBlocks(blocks, { query: '', tag: 'card' }).includes(untagged));
});

test('F8 no tag and an empty query returns every block unchanged', () => {
  assert.deepEqual(filterBlocks(blocks, { query: '' }), blocks);
  assert.deepEqual(filterBlocks(blocks, { query: '   ', tag: '' }), blocks);
});

test('F9 blockSearchText output is identical to the pre-move implementation', () => {
  const sample = block({
    slug: 'hero-banner', displayName: 'Hero Banner', category: 'marketing', bucket: 'brick',
    namespace: 'kokonut', tags: ['hero', 'kokonut'],
  });
  assert.equal(blockSearchText(sample), 'hero-banner Hero Banner marketing brick Arkitect hero kokonut hero Arkitect');
  assert.equal(blockSearchText(block({ slug: 'x', displayName: 'X', category: 'c', bucket: undefined, namespace: 'acme' })), 'x X c  acme');
});
