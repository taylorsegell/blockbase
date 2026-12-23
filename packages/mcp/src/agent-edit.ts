import { createHash } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { ComponentEditError, type AppliedComponentEdit, type ComponentEditErrorCode, type PreparedComponentEdit } from '@blockbase/core';
import { z } from 'zod';
import type { BlockPin } from './agent-turn-context.js';

export const EDIT_LIMITS = { edits: 20, text: 100_000 } as const;
export const editProposalIdSchema = z.string().regex(/^edit_[a-f0-9]{16}$/);
export const componentEditSchema = z.object({
  edits: z.array(z.object({
    path: z.string().min(1).max(1024),
    old_text: z.string().min(1).max(EDIT_LIMITS.text),
    new_text: z.string().max(EDIT_LIMITS.text),
  }).strict()).min(1).max(EDIT_LIMITS.edits),
}).strict();
const proposalSchema = componentEditSchema.extend({ proposalId: editProposalIdSchema }).strict();

export type AgentEdits = z.infer<typeof componentEditSchema>['edits'];
export type AgentEditProposal = z.infer<typeof proposalSchema>;
export type AgentEditReview = PreparedComponentEdit & { proposalId: string };
export type AgentEditOutcome = AppliedComponentEdit;
/** Codes the sidebar explains. Only `edit_failed_check_component` can follow a write. */
export type AgentEditErrorCode = ComponentEditErrorCode | 'edit_failed_check_component';

export function editProposalId({ componentId, revisionId }: BlockPin, edits: AgentEdits): string {
  const parts = [componentId, revisionId, edits.map(({ path, old_text, new_text }) => [path, old_text, new_text])];
  return `edit_${createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 16)}`;
}

const proposalFile = (selectionFile: string) => join(dirname(selectionFile), 'edit-proposal.json');

export async function writeEditProposal(selectionFile: string, block: BlockPin, edits: AgentEdits): Promise<string> {
  const path = proposalFile(selectionFile);
  const proposalId = editProposalId(block, edits);
  const staging = `${path}.${process.pid}.next`;
  await writeFile(staging, JSON.stringify({ proposalId, edits } satisfies AgentEditProposal), { mode: 0o600 });
  await rename(staging, path);
  return proposalId;
}

/** The stored proposal, or undefined when there is none or it is not of the expected shape. */
export async function readEditProposal(selectionFile: string): Promise<AgentEditProposal | undefined> {
  try {
    return proposalSchema.parse(JSON.parse(await readFile(proposalFile(selectionFile), 'utf8')));
  } catch {
    return undefined;
  }
}

export function deleteEditProposal(selectionFile: string): Promise<void> {
  return rm(proposalFile(selectionFile), { force: true });
}

/** The code of an edit core refused before any write, or undefined for any other failure. */
export function editRefusal(error: unknown): ComponentEditErrorCode | undefined {
  return error instanceof ComponentEditError ? error.code : undefined;
}
