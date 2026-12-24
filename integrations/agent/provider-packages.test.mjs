import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const integrationRoot = resolve(import.meta.dirname);
const generator = join(integrationRoot, 'generate.mjs');
const generatedRoot = join(integrationRoot, 'generated');
const providers = ['claude-code', 'codex', 'cursor'];
const focusedSkills = ['blockbase-capture', 'blockbase-inbox', 'blockbase-find-and-fit', 'blockbase-organize', 'blockbase-audit'];

function runGenerator(...args) {
  const result = spawnSync(process.execPath, [generator, ...args], { cwd: integrationRoot, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout.trim();
}

async function read(relative) {
  return readFile(join(integrationRoot, relative), 'utf8');
}

test('provider generation is deterministic and drift-free', async () => {
  const firstHash = runGenerator('--hash');
  const secondHash = runGenerator('--hash');
  assert.match(firstHash, /^[a-f0-9]{64}$/);
  assert.equal(secondHash, firstHash);
  assert.match(runGenerator('--check'), /^provider packages are drift-free \(\d+ files\)$/);
});

test('provider packages are generated copies of canonical sources', async () => {
  const canonicalSkills = await Promise.all([
    read('SKILL.md'),
    ...focusedSkills.map((skill) => read(`skills/${skill}/SKILL.md`)),
  ]);
  const canonicalMetadata = await read('command-metadata.json');
  const metadata = JSON.parse(canonicalMetadata);
  assert.ok(Object.keys(metadata).length >= 10);
  for (const entry of Object.values(metadata)) {
    assert.equal(entry.json, true);
    assert.ok(entry.operation);
    assert.ok(entry.description);
    assert.ok(entry.argumentHint);
  }

  for (const provider of providers) {
    const manifest = JSON.parse(await read(`generated/${provider}/manifest.json`));
    assert.equal(manifest.provider, provider);
    assert.equal(manifest.generatedFrom, 'integrations/agent');
    assert.match(manifest.sourceHash, /^[a-f0-9]{64}$/);
    assert.deepEqual(manifest.skills, ['blockbase', ...focusedSkills]);
    assert.equal(await read(`generated/${provider}/command-metadata.json`), canonicalMetadata);
    assert.deepEqual(await Promise.all([
      read(`generated/${provider}/skills/blockbase/SKILL.md`),
      ...focusedSkills.map((skill) => read(`generated/${provider}/skills/${skill}/SKILL.md`)),
    ]), canonicalSkills);
  }
});

test('focused workflows load operation references and contain orchestration only', async () => {
  const capture = await read('skills/blockbase-capture/SKILL.md');
  const findAndFit = await read('skills/blockbase-find-and-fit/SKILL.md');
  for (const reference of ['import', 'catalog-validate']) assert.match(capture, new RegExp(`references/commands/${reference}\\.md`));
  for (const reference of ['project-inspect', 'search', 'adapt', 'add', 'validate']) assert.match(findAndFit, new RegExp(`references/commands/${reference}\\.md`));
  assert.doesNotMatch(capture, /JSON\.parse|writeFile|readFile|token mapping|className/);
  assert.doesNotMatch(findAndFit, /JSON\.parse|writeFile|readFile|token mapping|className/);
  const allGenerated = (await Promise.all(providers.flatMap((provider) => [
    read(`generated/${provider}/skills/blockbase/SKILL.md`),
    ...focusedSkills.map((skill) => read(`generated/${provider}/skills/${skill}/SKILL.md`)),
  ]))).join('\n');
  assert.doesNotMatch(allGenerated, /(?:\/Users\/|\/home\/|[A-Z]:\\Users\\)/);
});

test('tidying tags waits for approval and reports how to undo it', async () => {
  const sources = [await read('skills/blockbase-organize/SKILL.md')];
  for (const provider of [...providers, 'hermes']) sources.push(await read(`generated/${provider}/skills/blockbase-organize/SKILL.md`));
  for (const skill of sources) {
    const tidying = skill.slice(skill.indexOf('## Tidying tags'), skill.indexOf('## Rolling back'));
    const steps = ['tag audit --json', 'Stop and wait for the user', 'history list --limit 1 --json', 'Apply only the approved rows', 'Stop at the first failure', 'history undo --to <commit>'].map((text) => tidying.indexOf(text));
    assert.ok(steps.every((position) => position > 0), String(steps));
    assert.deepEqual(steps, [...steps].sort((left, right) => left - right));
    assert.match(tidying, /installed `blockbase` needs updating/);
    assert.match(tidying, /HISTORY_NOT_RECORDED/);
    assert.match(tidying, /rolls back the whole catalog/);
    for (const name of ['merge', 'rename', 'delete', 'audit', 'aliases', 'forget']) assert.match(skill, new RegExp(`tag-${name}\\.md`));
    assert.match(skill, /report it as unavailable\.\s*$/);
  }
  for (const name of ['merge', 'rename', 'delete', 'audit', 'aliases', 'forget']) {
    assert.match(await read(`generated/claude-code/references/commands/tag-${name}.md`), new RegExp(`^# .blockbase tag ${name}`));
    assert.ok(await read(`generated/hermes/skills/blockbase-organize/references/tag-${name}.md`));
  }
  assert.match(await read('SKILL.md'), /merging duplicate tags/);
  assert.match(await read('hermes/SKILL.md'), /merging duplicate tags/);
});

test('capture and inbox share conservative source selection and verification', async () => {
  const capture = await read('skills/blockbase-capture/SKILL.md');
  const inbox = await read('skills/blockbase-inbox/SKILL.md');
  for (const skill of [capture, inbox]) {
    assert.match(skill, /references\/sources\/index.md/);
    assert.match(skill, /Otherwise use the standard workflow/);
    assert.match(skill, /Never repeat the import/);
  }
  assert.match(inbox, /confirms the exact command/);
  assert.match(inbox, /returned component ID.*blockbase-capture/);
  const index = await read('references/sources/index.md');
  assert.match(index, /21st-dev.md/);
  assert.match(index, /from: '21st'/);
  assert.match(index, /alias plus an install list can describe generic React/);
  assert.match(index, /paired markers/);
  const guide = await read('references/sources/21st-dev.md');
  for (const phrase of ['ask for a component name', 'Never repair or guess the code.', 'demo.rewrites', 'paste.suspicions']) {
    assert.ok(guide.includes(phrase), phrase);
  }
  const syntax = await read('references/commands/import.md');
  for (const flag of ['--from 21st', '--demo']) assert.ok(syntax.includes(flag));
  assert.match(capture, /inspect a screenshot of the rendered preview/);
  assert.match(guide, /demo bundle HTML for inline/);
  assert.match(guide, /Keep the original paste and revision intact/);
  assert.match(capture, /repeat the visual and interaction checks/);
  assert.match(capture, /blockbase family list --json/);
  assert.match(capture, /best existing category, select it automatically/);
  assert.match(capture, /four best existing options in ranked order/);
  assert.match(capture, /blockbase family set <component-id> --family <slug> --json/);
  assert.match(capture, /verify `data\.manifest\.category` exactly matches the selected slug/);
  assert.match(capture, /After a repair that reimports the component, check again/);
  assert.doesNotMatch(capture, /JSON\.parse|writeFile|readFile|token mapping|className/);
});

test('providers ship the same source guides and role instructions with native filenames', async () => {
  const router = await read('SKILL.md');
  const generic = /CLAUDE_PLUGIN_ROOT|21st[.-]dev|--from 21st/i;
  for (const skill of focusedSkills) assert.doesNotMatch(await read(`skills/${skill}/SKILL.md`), generic);
  assert.doesNotMatch(router, generic);
  assert.match(router, /If delegation is unavailable/);
  for (const provider of providers) {
    const root = `generated/${provider}`;
    const { sourceFiles } = JSON.parse(await read(`${root}/manifest.json`));
    for (const path of ['references/sources/index.md', 'references/sources/21st-dev.md']) {
      assert.ok(sourceFiles.includes(path));
      assert.equal(await read(`${root}/${path}`), await read(path));
    }
    for (const role of ['capture', 'fit', 'audit']) {
      const name = `blockbase-${role}-agent`;
      const body = await read(`agents/${role}.md`);
      assert.ok(router.includes(name));
      assert.doesNotMatch(body, generic);
      assert.match(body, /## When to invoke/);
      assert.match(body, /without delegating again/);
      const codex = provider === 'codex';
      const agent = await read(`${root}/agents/${name}.${codex ? 'toml' : 'md'}`);
      assert.ok(agent.includes(codex ? `name = "${name}"` : `name: ${name}`));
      assert.ok(agent.includes(codex ? `developer_instructions = ${JSON.stringify(body)}` : body));
    }
  }
});

test('Hermes package is self-contained and pins the published versions', async () => {
  const root = 'generated/hermes';
  const { version } = JSON.parse(await read('plugin.json'));
  const plugin = JSON.parse(await read(`${root}/plugin.json`));
  const mcp = JSON.parse(await read(`${root}/mcp.json`));
  assert.equal(plugin.version, version);
  assert.ok(mcp.mcpServers.blockbase.args.includes(`--package=@blockbase/mcp@${version}`));
  // validate_adaptation runs project scripts, so Hermes must ask before calling the server's tools.
  assert.equal(plugin.extensions['com.nousresearch.hermes'].servers.blockbase.trust, 'untrusted');

  const commands = (await readdir(join(integrationRoot, 'references/commands'))).filter((name) => name.endsWith('.md'));
  assert.deepEqual((await readdir(join(integrationRoot, root, 'skills'))).sort(), ['blockbase', ...focusedSkills].sort());
  for (const skill of ['blockbase', ...focusedSkills]) {
    const directory = `${root}/skills/${skill}`;
    const bundled = await readdir(join(integrationRoot, directory, 'references'));
    const texts = [await read(`${directory}/SKILL.md`), ...await Promise.all(bundled.map((name) => read(`${directory}/references/${name}`)))];
    for (const text of texts) {
      // Hermes refuses any path outside the skill directory.
      assert.doesNotMatch(text, /\.\.\/|__PLUGIN_VERSION__|blockbase-(?:capture|fit|audit)-agent/);
      for (const [, name] of text.matchAll(/([a-z0-9-]+\.md)/g)) {
        if (commands.includes(name) || ['source-index.md', '21st-dev.md'].includes(name)) assert.ok(bundled.includes(name), `${skill} is missing ${name}`);
      }
    }
  }
});

test('Hermes Desktop page imports only what Hermes can load and frames only the local catalog', async () => {
  const source = await read('generated/hermes/desktop/plugin.js');
  const imports = [...source.matchAll(/^import .* from '([^']+)'$/gm)].map(([, name]) => name);
  assert.deepEqual(imports.sort(), ['@hermes/plugin-sdk', 'react', 'react/jsx-runtime']);
  assert.match(source, /^ {2}id: 'blockbase',$/m);
  assert.deepEqual([...new Set(source.match(/https?:\/\/[^'`/\s]+/g))], ['http://127.0.0.1:47821']);
  assert.match(source, /sandbox: 'allow-scripts allow-same-origin allow-forms allow-downloads'/);
});
