import { randomUUID } from 'node:crypto';
import { lstat, readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import type { AdaptationBundle } from '@blockbase/contracts';
import { applyAdaptation, createApplyPlan, prepareComponentAdaptation, sha256, validateAdaptation } from '@blockbase/core';
import { z } from 'zod';
import type { BlockPin } from './agent-turn-context.js';

export const destinationSchema = z.object({
  id: z.string().min(1).max(80),
  label: z.string().min(1).max(120),
  path: z.string().min(1),
  checks: z.array(z.string().min(1).max(150)).max(3).optional(),
  previewUrl: z.string().url().refine((value) => {
    const url = new URL(value);
    return url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname) && !url.username && !url.password;
  }).optional(),
}).strict();

export type AgentDestination = z.infer<typeof destinationSchema>;
export type AdaptationReview = {
  id: string;
  destination: { id: string; label: string };
  block: BlockPin;
  files: Array<{ path: string; operation: string; before: string; after: string }>;
  collisions: string[];
  warnings: string[];
  residuals: string[];
  dependencies: AdaptationBundle['dependencyDelta'];
  checks: string[];
};
export type AdaptationOutcome = { status: 'passed' | 'failed' | 'blocked'; files: string[]; checks: Array<{ command: string; status: string }>; previewUrl?: string };

export class AgentAdaptationError extends Error {
  constructor(readonly code: string) { super(code); }
}

export async function resolveDestination(input: AgentDestination): Promise<AgentDestination> {
  const path = await realpath(input.path);
  if (!(await stat(path)).isDirectory()) throw new AgentAdaptationError('destination_unavailable');
  return { ...input, path };
}

async function safeTarget(root: string, target: string) {
  const rel = relative(root, join(root, target));
  if (!rel || isAbsolute(target) || rel === '..' || rel.startsWith(`..${sep}`)) {
    throw new AgentAdaptationError('unsafe_destination');
  }
  let path = root;
  const parts = rel.split(sep);
  for (const [index, part] of parts.entries()) {
    path = join(path, part);
    const metadata = await lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (!metadata) break;
    if (metadata.isSymbolicLink() || (index === parts.length - 1 ? !metadata.isFile() : !metadata.isDirectory())) {
      throw new AgentAdaptationError('unsafe_destination');
    }
  }
  return join(root, rel);
}

export async function prepareAgentAdaptation(catalogRoot: string, destination: AgentDestination, block: BlockPin) {
  if (await realpath(destination.path) !== destination.path) throw new AgentAdaptationError('destination_changed');
  const info = await stat(destination.path);
  const bundle = await prepareComponentAdaptation(block.componentId, {
    catalogRoot, projectPath: destination.path, revision: block.revisionId,
  });
  if (bundle.componentId !== block.componentId || bundle.revisionId !== block.revisionId) {
    throw new AgentAdaptationError('adaptation_stale');
  }
  const plan = await createApplyPlan(bundle);
  const checks = bundle.validationCommands.filter((command) => destination.checks?.includes(command));
  const files = await Promise.all(bundle.files.map(async (file) => {
    const path = await safeTarget(destination.path, file.path);
    const before = file.operation === 'create' ? '' : await readFile(path, 'utf8');
    if (file.targetHash && sha256(before) !== file.targetHash) throw new AgentAdaptationError('adaptation_stale');
    return { path: file.path, operation: file.operation, before, after: file.content };
  }));
  if (files.length === 0 || files.length > 50 || files.reduce((size, file) => size + file.before.length + file.after.length, 0) > 1_000_000) {
    throw new AgentAdaptationError('preview_size');
  }
  const packageFile = await safeTarget(destination.path, 'package.json');
  const packageHash = sha256(await readFile(packageFile, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return '';
  }));
  const review: AdaptationReview = {
    id: randomUUID(), block, destination: { id: destination.id, label: destination.label }, files,
    collisions: [...plan.blocked, ...files.filter((file) => file.operation !== 'create').map((file) => file.path)],
    warnings: bundle.warnings, residuals: bundle.residuals, dependencies: bundle.dependencyDelta, checks,
  };
  const signature = JSON.stringify([info.dev, info.ino, bundle.bundleId, packageHash, review.files.map(({ path, operation }) => [path, operation]), checks]);
  return { review, bundle, signature, blocked: plan.blocked.length > 0 };
}

export async function applyAgentAdaptation(
  catalogRoot: string,
  destination: AgentDestination,
  planned: Awaited<ReturnType<typeof prepareAgentAdaptation>>,
): Promise<AdaptationOutcome> {
  const fresh = await prepareAgentAdaptation(catalogRoot, destination, planned.review.block);
  if (fresh.signature !== planned.signature || fresh.blocked) throw new AgentAdaptationError('adaptation_stale');
  await applyAdaptation(planned.bundle, { catalogRoot });
  const files = planned.bundle.files.map((file) => file.path);
  try {
    const checks = planned.review.checks;
    const checked = await validateAdaptation(
      { ...planned.bundle, validationCommands: checks, manifest: { ...planned.bundle.manifest, validationCommands: checks } },
      { projectPath: destination.path, mode: 'applied', timeoutMs: 20_000 },
    );
    return {
      status: checked.status, files,
      checks: checked.commands.map(({ command, status }) => ({ command, status })),
      ...(destination.previewUrl && { previewUrl: destination.previewUrl }),
    };
  } catch {
    return { status: 'failed', files, checks: [], ...(destination.previewUrl && { previewUrl: destination.previewUrl }) };
  }
}
