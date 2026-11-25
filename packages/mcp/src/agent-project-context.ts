import { realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { inspectProject } from '@blockbase/core';
import type { AgentDestination } from './agent-adaptation.js';

export type ProjectAttachment = {
  framework?: { name: string; version?: string; source: string };
  conventions: { filenameCase: string; componentDirectory?: string; importAlias?: string; sources: string[] };
  tokens: Array<{ name: string; value: string; source: string; line: number }>;
};

const privateName = /(?:secret|password|passwd|credential|(?:api|access|private)[_-]?key|auth[_-]?token|\.env(?:\.|$))/i;
const tokenName = /^--[a-z]{1,14}(?:-[a-z0-9]{1,14}){0,5}$/i;
const designValue = /^(?:#[a-f0-9]{3,8}|-?\d{1,6}(?:\.\d{1,6})?(?:px|rem|em|%|vw|vh|deg|ch|ms|s)?|(?:rgb|rgba|hsl|hsla|oklch|oklab)\([\d.% ,/+\-]{1,80}\)|var\(--[a-z][a-z0-9-]{0,46}\)|transparent|currentColor|none)$/i;

async function containedPath(root: string, path: string) {
  if (isAbsolute(path) || !/^[a-z0-9_./-]{1,140}$/i.test(path) || privateName.test(path)
      || path.split('/').some((part) => !part || part === '..' || part === '.')) return undefined;
  const actual = await realpath(join(root, path)).catch(() => undefined);
  if (!actual) return undefined;
  const rel = relative(root, actual);
  if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep) || privateName.test(rel)) return undefined;
  return path;
}

export async function prepareProjectAttachment(destination: AgentDestination): Promise<ProjectAttachment> {
  const root = destination.path;
  if (await realpath(root) !== root) throw new Error('Destination changed');
  const project = await inspectProject(root, { maxFileBytes: 128 * 1024, maxComponentSamples: 4 });
  const { name, version } = project.framework;
  const frameworkEvidence = project.evidence.find(({ fact }) => fact === `Framework detected: ${name}${version ? ` ${version}` : ''}.`);
  const frameworkSource = frameworkEvidence && await containedPath(root, frameworkEvidence.path);
  const framework = frameworkSource && /^(react|vite|next|create-react-app|remix)$/.test(name)
    ? { name, ...((version && /^[~^]?\d{1,3}(?:\.\d{1,4}){0,2}$/.test(version)) && { version }), source: frameworkSource }
    : undefined;

  const { filenameCase, componentDirectory, importAlias } = project.conventions;
  const directory = await containedPath(root, componentDirectory);
  const sources: string[] = [];
  for (const evidence of project.evidence) {
    if (!/^(Component directory |Filename case |Import alias |Deterministic bounded component convention sample)/.test(evidence.fact)) continue;
    const source = await containedPath(root, evidence.path);
    if (source && !sources.includes(source)) sources.push(source);
    if (sources.length === 4) break;
  }
  const tokens: ProjectAttachment['tokens'] = [];
  for (const [name, value] of Object.entries({ ...project.tokens.values, ...project.tokens.aliases }).sort(([a], [b]) => a.localeCompare(b))) {
    if (tokens.length >= 20) break;
    if (!tokenName.test(name) || privateName.test(name) || !designValue.test(value) || privateName.test(value)) continue;
    const evidence = project.evidence.find(({ path, fact }) =>
      /\.(?:css|pcss|scss)$/i.test(path) && ['light', 'dark', 'unknown'].some((mode) => fact.startsWith(`Token ${name} (${mode}) = ${value} at line `)));
    if (!evidence) continue;
    const source = await containedPath(root, evidence.path);
    const line = Number(/ at line (\d+)\.$/.exec(evidence.fact)?.[1]);
    if (source && Number.isSafeInteger(line) && line > 0) tokens.push({ name, value, source, line });
  }
  return {
    ...(framework && { framework }),
    conventions: {
      filenameCase, ...(directory && { componentDirectory: directory }),
      ...(directory && importAlias && /^[@~][a-z0-9-]{0,16}\/?$/i.test(importAlias) && !privateName.test(importAlias) && { importAlias }),
      sources,
    },
    tokens,
  };
}
