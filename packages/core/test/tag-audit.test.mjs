import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { auditTags, dismissTagSuggestion } from '../dist/organize/index.js';
import { auditTagList, singularWord } from '../dist/organize/tag-audit.js';
import { listCatalogHistory } from '../dist/store/history/index.js';
import { removeCatalog, snapshot, tagCatalog, writeTags } from './tag-catalog.mjs';

const noRules = { schemaVersion: '1', aliases: {}, dismissed: [] };
/** Audits blocks given as tag lists, or as `{ category, tags }`. */
const audit = (blocks, rules = {}, families = []) => auditTagList(blocks.map((block) => (Array.isArray(block) ? { category: 'imported', tags: block } : block)), families, { ...noRules, ...rules });
const brief = (result) => result.groups.map(({ kind, confidence, kept, tags }) => [kind, confidence, kept.tag, tags.map(({ tag }) => tag).sort()]);

const known = {
  one: { category: 'heroes', tags: ['hero', 'kpi', 'menu', 'kpi-stats', 'glass'] },
  two: { category: 'heroes', tags: ['heroes', 'kpi', 'menu', 'stats-kpis', 'class'] },
  three: { category: 'cards', tags: ['kpis', 'menus', 'Data Viz', 'data-viz', 'news'] },
  four: { category: 'data-viz', tags: ['data-viz', 'kpi-stats', 'avatars', 'status', 'focus', 'axis'] },
};

test('should list each known group with a kept tag and reason', async () => {
  const root = await tagCatalog(known, { aliases: { avatars: 'avatar' } });
  try {
    await writeFile(join(root, 'taxonomy.json'), JSON.stringify({ schemaVersion: '1', families: [{ slug: 'cards', name: 'Data Viz' }] }));
    const before = await snapshot(root);
    const result = await auditTags(root);
    assert.deepEqual(brief(result), [
      ['spelling', 'high', 'data-viz', ['Data Viz', 'data-viz']],
      ['plural', 'high', 'hero', ['hero', 'heroes']],
      ['plural', 'high', 'kpi', ['kpi', 'kpis']],
      ['plural', 'high', 'menu', ['menu', 'menus']],
      ['word-order', 'medium', 'kpi-stats', ['kpi-stats', 'stats-kpis']],
      ['shared-stem', 'low', 'kpi', ['kpi', 'kpi-stats']],
    ]);
    assert.ok(result.groups.every((group) => group.reason && group.affectedBlocks > 0));
    assert.deepEqual(result.categoryEchoes.map(({ tag, kept, blocks }) => [tag, kept, blocks]), [
      ['Data Viz', 'cards', 1], ['data-viz', 'cards', 1], ['data-viz', 'data-viz', 1], ['hero', 'heroes', 1], ['heroes', 'heroes', 1],
    ]);
    assert.deepEqual(result.remembered.map(({ tag, kept }) => [tag, kept]), [['avatars', 'avatar']]);
    const once = ['avatars', 'axis', 'class', 'focus', 'glass', 'hero', 'heroes', 'kpis', 'menus', 'news', 'stats-kpis', 'status'];
    assert.deepEqual(result.singleUse, ['Data Viz', ...once].map((tag) => ({ tag, blocks: 1, kept: tag, reason: 'Only one block has it.' })));
    assert.doesNotMatch(JSON.stringify(result), /"(statu|focu|axi|new|clas|glas)"/);
    assert.deepEqual(result.totals, { blocks: 4, tags: 17, groups: 6, dismissedGroups: 0 });
    assert.deepEqual(await auditTags(root), result);
    assert.deepEqual(await snapshot(root), before);
  } finally {
    await removeCatalog(root);
  }
});

test('should find singular forms by the documented rules', () => {
  const expected = { heroes: 'hero', shoes: 'shoe', toes: 'toe', kpis: 'kpi', menus: 'menu', glass: 'glass', bus: 'bus', galleries: 'gallery', boxes: 'box', dishes: 'dish', classes: 'class', status: 'statu' };
  assert.deepEqual(Object.fromEntries(Object.keys(expected).map((word) => [word, singularWord(word)])), expected);
});

test('should not group unrelated tags', () => {
  assert.deepEqual(audit([['glass', 'class', 'news', 'status', 'focus', 'axis', 'a', '-', '_']]).groups, []);
});

test('should keep opposite directions apart and still group reordered words', () => {
  assert.deepEqual(audit([['text-to-speech', 'speech-to-text', 'image-to-text', 'text-to-image', 'fade-in-image', 'image-fade-in']]).groups, []);
  assert.deepEqual(brief(audit([['text-to-speech'], ['Text to Speech']])).map(([kind]) => kind), ['spelling']);
  assert.deepEqual(brief(audit([['kpi-stats'], ['stats-kpis']])).map(([kind]) => kind), ['word-order']);
});

test('should choose the kept tag by the documented order', () => {
  const kept = (blocks, rules) => audit(blocks, rules).groups[0].kept;
  assert.equal(kept([['Card'], ['Card'], ['cards']]).tag, 'cards', 'a valid tag beats a more used invalid one');
  assert.equal(kept([['cards'], ['cards'], ['card']], { aliases: { cards: 'tile' } }).tag, 'card', 'an old wording is not kept');
  assert.equal(kept([['cards'], ['cards'], ['card']]).tag, 'cards', 'more blocks');
  assert.equal(kept([['cards'], ['card']]).tag, 'card', 'singular');
  assert.equal(kept([['data-viz'], ['viz-data']]).tag, 'data-viz', 'alphabetical');
  assert.deepEqual(kept([['Logo Grid'], ['logo grid']]), { tag: 'logo-grid', blocks: 0, isNew: true });
});

test('should join stronger matches into one group and name its weakest link', () => {
  assert.deepEqual(brief(audit([['stat-card'], ['stat-cards'], ['card-stat']])), [['word-order', 'medium', 'card-stat', ['card-stat', 'stat-card', 'stat-cards']]]);
  assert.deepEqual(brief(audit([['logo', 'logo-cloud'], ['logo', 'logo-clouds'], ['logo-cloud']])).at(-1), ['shared-stem', 'low', 'logo', ['logo', 'logo-cloud']]);
});

test('should keep a dismissed group hidden until it gains a tag', async () => {
  const root = await tagCatalog({ a: ['icon'], b: ['icons'], c: ['ICON'], d: ['x'] });
  try {
    const [group] = (await auditTags(root)).groups;
    await dismissTagSuggestion(root, group.tags.map(({ tag }) => tag));
    assert.equal((await listCatalogHistory(root)).entries[0].operation, 'tag.dismiss');
    assert.deepEqual((await auditTags(root)).groups, []);
    assert.equal((await auditTags(root)).totals.dismissedGroups, 1);
    await writeTags(root, 'd', ['icons']);
    assert.deepEqual((await auditTags(root)).groups, [], 'changed counts');
    await writeTags(root, 'c', []);
    assert.deepEqual((await auditTags(root)).groups, [], 'a removed tag');
    await writeTags(root, 'c', ['i-con', 'icons.']);
    assert.deepEqual(brief(await auditTags(root)).map((entry) => entry[3]), [['icon', 'icons', 'icons.']], 'a new tag');
    const before = await snapshot(root);
    await assert.rejects(() => dismissTagSuggestion(root, []), (error) => error.code === 'ORGANIZE_INVALID_ARGUMENT');
    assert.deepEqual(await snapshot(root), before);
  } finally {
    await removeCatalog(root);
  }
});

test('should keep a dismissed shared word hidden when the tag standing in for a group changes', () => {
  const rules = { dismissed: [['logo', 'logo-cloud']] };
  const stems = (blocks) => audit(blocks, rules).groups.filter(({ kind }) => kind === 'shared-stem');
  assert.deepEqual(stems([['logo'], ['logo-cloud'], ['logo-clouds'], ['logo-clouds']]), []);
  assert.equal(stems([['logo'], ['logo-cloud'], ['logo-wall']]).length, 1);
});
