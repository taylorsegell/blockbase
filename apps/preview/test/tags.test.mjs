import assert from 'node:assert/strict';
import test from 'node:test';
import { filterTags, groupChange, mergeChange, renameChange, sortTags, summarizeTags, tagFromRoute, tagHash, tagKey } from '../src/lib/tags.ts';

const block = (displayName, category, tags) => ({ displayName, category, tags });
const blocks = [
  block('Zeta', 'heroes', ['hero', 'dark']),
  block('Alpha', 'cards', ['hero', 'framer', 'kokonutui']),
  block('Mid', 'cards', ['Hero', 'arkitect']),
];

test('tags are counted once per block, most used first, then by name', () => {
  assert.deepEqual(
    summarizeTags(blocks).map(({ label, blocks: tagged }) => [label, tagged.length]),
    [['hero', 3], ['Arkitect', 2], ['dark', 1]],
  );
  assert.deepEqual(summarizeTags([]), []);
  assert.deepEqual(summarizeTags([block('A', 'cards', [' '])]), []);
});

test('a tag lists its blocks by name and its categories by size', () => {
  const [hero] = summarizeTags(blocks);
  assert.deepEqual(hero.blocks.map((item) => item.displayName), ['Alpha', 'Mid', 'Zeta']);
  assert.deepEqual(hero.categories, ['cards', 'heroes']);
});

test('sorting by name does not change the list it was given', () => {
  const tags = summarizeTags(blocks);
  assert.deepEqual(sortTags(tags, 'name').map((tag) => tag.label), ['Arkitect', 'dark', 'hero']);
  assert.equal(tags[0].label, 'hero');
});

test('the filter matches part of a name in any case; a blank query keeps every tag', () => {
  const tags = summarizeTags(blocks);
  assert.deepEqual(filterTags(tags, ' HER ').map((tag) => tag.label), ['hero']);
  assert.deepEqual(filterTags(tags, 'none'), []);
  assert.equal(filterTags(tags, '  '), tags);
});

test('a tag survives the trip through its route', () => {
  for (const tag of ['hero', 'a/b c', '100%', 'c#', 'é?&=']) {
    assert.equal(tagFromRoute(tagHash(tag).slice(1)), tagKey(tag));
  }
});

test('tags shown under one label share a route, and a malformed escape does not throw', () => {
  assert.equal(tagHash('framer'), tagHash('Arkitect'));
  assert.equal(tagFromRoute('tag/framer'), 'arkitect');
  assert.equal(tagFromRoute('tag/100%'), '100%');
});

test('a row keeps the exact stored wordings behind its label', () => {
  const tags = summarizeTags([...blocks, block('Spaced', 'cards', ['Logo Grid'])]);
  const stored = Object.fromEntries(tags.map((tag) => [tag.label, tag.stored]));
  assert.deepEqual(stored, { hero: ['Hero', 'hero'], Arkitect: ['arkitect', 'framer', 'kokonutui'], dark: ['dark'], 'Logo Grid': ['Logo Grid'] });
});

test('a row change names stored wordings and leaves the kept tag out', () => {
  const tags = summarizeTags([...blocks, block('Spaced', 'cards', ['Logo Grid'])]);
  const row = (label) => tags.find((tag) => tag.label === label);
  assert.deepEqual(renameChange(row('hero'), ' Banner '), { kind: 'rename', source: 'Hero', target: 'banner' });
  assert.deepEqual(renameChange(row('Arkitect'), 'arkitect'), { kind: 'merge', sources: ['framer', 'kokonutui'], target: 'arkitect', create: true });
  assert.deepEqual(mergeChange(row('dark'), row('Arkitect')), { kind: 'merge', sources: ['dark'], target: 'arkitect', create: true });
  assert.deepEqual(mergeChange(row('dark'), row('Logo Grid')), { kind: 'merge', sources: ['dark', 'Logo Grid'], target: 'logo-grid', create: true });
  assert.deepEqual(mergeChange(row('dark'), row('hero')), { kind: 'merge', sources: ['dark'], target: 'hero', create: false });
  assert.deepEqual(mergeChange(row('Arkitect'), row('dark')), { kind: 'merge', sources: ['arkitect', 'framer', 'kokonutui'], target: 'dark', create: false });
  const group = { kept: { tag: 'icon', isNew: false }, tags: [{ tag: 'icons' }, { tag: 'icon' }] };
  assert.deepEqual(groupChange(group), { kind: 'merge', sources: ['icons'], target: 'icon', create: false });
});
