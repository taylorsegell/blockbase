const SECTIONS = [
  ['ai-composers', 'Composers', [
    'ai-memory', 'ai-thinking-orb-and-input', 'ai-input-search', 'arkitect-assistant',
    'chat-input', 'prompt-composer', 'handoff-beam',
  ]],
  ['ai-voice', 'Voice', ['voice-input', 'voice-session']],
  ['ai-prompt-controls', 'Prompt Controls & Launchers', [
    'ask-ai', 'memory-chips', 'model-selector', 'suggestion-banner',
  ]],
  ['ai-chat-layouts', 'Chat Layouts', ['ascii-chat', 'ai-chat-card', 'animated-ai-chat']],
  ['ai-conversation', 'Conversation & Context', [
    'chat-messages', 'conversation-list', 'message-actions', 'code-block',
    'citation-sources', 'web-search', 'insight-cards',
  ]],
  ['ai-agent-workflows', 'Agent Workflows', [
    'workflow-agent', 'agent-plan', 'agent-steps', 'agent-trace', 'reasoning-trace',
    'status-tracker', 'task-rows', 'tool-chips',
  ]],
  ['ai-review', 'Review & Edits', ['approval-card', 'diff-view', 'inline-edit']],
  ['ai-feedback', 'States & Feedback', [
    'chat-empty-state', 'error-state', 'loading-state', 'quota-banner',
    'streaming-text', 'thinking-dots', 'usage-meter',
  ]],
] as const;

const sectionBySlug = new Map<string, string>(
  SECTIONS.flatMap(([id, , slugs]) => slugs.map((slug) => [slug, id] as const)),
);
const labels = new Map<string, string>(SECTIONS.map(([id, label]) => [id, label]));

// Keep the existing placement for AI blocks outside the curated set.
const legacySectionByBucket = new Map([
  ['brick', 'ai-signals'],
  ['build', 'ai-parts'],
  ['creation', 'ai-screens'],
]);

/** Tags that decide where the catalog page places an AI chat block: `jarvis`, and `eagle-eye` with `avatar`. */
export const AI_PLACEMENT_TAGS: readonly string[] = ['jarvis', 'eagle-eye', 'avatar'];

export function aiChatSection(entry: { slug: string; bucket: string | null; tags: readonly string[] }): string {
  if (entry.tags.includes('jarvis')) return 'jarvis';
  return sectionBySlug.get(entry.slug) ?? legacySectionByBucket.get(entry.bucket ?? '') ?? 'ai-parts';
}

export function aiChatSectionLabel(id: string): string | undefined {
  return labels.get(id);
}
