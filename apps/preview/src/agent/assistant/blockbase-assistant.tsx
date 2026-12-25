// Adopted from catalog component cmp_ai-chats_arkitect-assistant, revision sha256:6eb19096e33beaea84252d0835e3a5871532e59602625002fac8d3d4447f7a0b (original/arkitect-assistant.tsx); licence and attribution unknown in the catalog.
'use client';

import {
  AssistantRuntimeProvider, ComposerPrimitive, MessagePrimitive, ThreadPrimitive, useAui, useAuiState,
} from '@assistant-ui/react';
import type { AssistantRuntime } from '@assistant-ui/react';
import { createContext, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ComponentProps, ReactNode, RefObject } from 'react';
import { ArrowUpRight, HelpCircle, History, Minus, PanelRight } from 'lucide-react';
import { ConversationHistory, type ConversationHistoryProps } from './assistant-details';
import { BlocksLogo } from './blocks-logo';
import './blockbase-assistant.css';

const modeEasing = 'cubic-bezier(0.16, 1, 0.3, 1)';
const ISSUE_TEXT = { connecting: 'Connecting', disconnected: 'Connection problem', attention: 'Needs attention' } as const;

export type ChatMode = 'mini' | 'sidebar';

type PartComponents = ComponentProps<typeof MessagePrimitive.Parts>['components'];

export interface BlockbaseAssistantProps {
  runtime: AssistantRuntime;
  /** Controlled layout; the owner posts the layout message to the catalog page. */
  mode: ChatMode;
  onModeChange: (mode: ChatMode) => void;
  suggestions?: readonly string[];
  /** Header line under the brand (the block being viewed). */
  context?: ReactNode;
  /** Status line in the sidebar header (connection state). */
  statusLabel?: ReactNode;
  threadTitle?: string;
  /** Host-owned thread list; the component never switches threads itself. */
  history: Omit<ConversationHistoryProps, 'id' | 'onClose'>;
  /** Nodes beside the collapse button. */
  headerActions?: ReactNode;
  /** Region between the history bar and the transcript. */
  notices?: ReactNode;
  /** Region directly above the composer (sidebar only). */
  accessory?: ReactNode;
  /** When set, replaces the transcript. */
  panelView?: ReactNode;
  /** Extra content under a message, keyed by the turn it belongs to. */
  messageExtras?: (turnKey: string | undefined, role: 'user' | 'assistant') => ReactNode;
  /** Turn keys in transcript order; message pair `n` belongs to `turnKeys[n]`. */
  turnKeys?: readonly string[];
  partComponents: PartComponents;
  /** Row under the composer (sidebar only). */
  composerOptions?: ReactNode;
  disabled?: boolean;
  disabledReason?: string;
  /** Mini placeholder naming what the agent will be asked about. */
  miniPlaceholder?: string;
  /** Alt+C in the platform's wording, shown as a key hint in the mini bar and in the sidebar footer. */
  shortcutLabel?: string;
  /** Mini only: a marker on Expand while the session connects or after it failed. */
  connectionIssue?: 'connecting' | 'disconnected' | 'attention';
  /** Receives a function that focuses the message box (used by the page's focus request). */
  focusRef?: RefObject<(() => void) | undefined>;
  /** False while a held turn waits for the session; the notices carry the status instead. */
  showGenerating?: boolean;
}

type MessageSlots = Pick<BlockbaseAssistantProps, 'messageExtras' | 'turnKeys' | 'partComponents'>;
const MessageSlotsContext = createContext<MessageSlots>({ partComponents: undefined });

function ChatMessage() {
  const { messageExtras: extras, turnKeys, partComponents: parts } = useContext(MessageSlotsContext);
  const role = useAuiState(state => state.message.role);
  const status = useAuiState(state => state.message.status);
  const position = useAuiState(state => state.thread.messages.findIndex(message => message.id === state.message.id));
  const turnKey = position >= 0 ? turnKeys?.[Math.floor(position / 2)] : undefined;
  const speaker = role === 'assistant' ? 'assistant' : 'user';

  return (
    <MessagePrimitive.Root asChild>
      <article className="ark-assistant__message" data-role={role}>
        <strong>{role === 'assistant' ? 'Blockbase agent' : 'You'}</strong>
        <div className="ark-assistant__message-text"><MessagePrimitive.Parts components={parts} /></div>
        {status?.type === 'incomplete' && status.reason === 'cancelled' &&
          <div className="ark-assistant__waiting">Response stopped</div>}
        {status?.type === 'incomplete' && status.reason === 'error' &&
          <div className="ark-assistant__error" role="alert">Couldn’t generate a reply. Try again.</div>}
        {extras?.(turnKey, speaker)}
      </article>
    </MessagePrimitive.Root>
  );
}

const messageComponents = { Message: ChatMessage };

export function BlockbaseAssistant({ runtime, ...props }: BlockbaseAssistantProps) {
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <BlockbaseChatLayout {...props} />
    </AssistantRuntimeProvider>
  );
}

function BlockbaseChatLayout({
  mode, onModeChange, suggestions = [], context, statusLabel, history: historyProps, headerActions, notices,
  accessory, panelView, messageExtras, turnKeys, partComponents, composerOptions, disabled, disabledReason, showGenerating = true,
  miniPlaceholder = 'Ask about the catalog…', shortcutLabel = 'Alt C', connectionIssue, focusRef,
}: Omit<BlockbaseAssistantProps, 'runtime'>) {
  const [historyOpen, setHistoryOpen] = useState(false);
  const historyId = useId();
  const historyButton = useRef<HTMLButtonElement>(null);
  const sending = useAuiState(state => state.thread.isRunning);
  const canSend = useAuiState(state => state.composer.canSend && !!state.composer.text.trim());
  const canCancel = useAuiState(state => state.composer.canCancel);
  const messageCount = useAuiState(state => state.thread.messages.length);
  const transcript = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const sidebarSurface = useRef<HTMLDivElement>(null);
  const previousMode = useRef<ChatMode>(mode);
  const composerId = useId();
  const helpId = useId();
  const isMini = mode === 'mini';
  const aui = useAui();
  const slots = useMemo(() => ({ messageExtras, turnKeys, partComponents }), [messageExtras, turnKeys, partComponents]);

  function changeMode(nextMode: ChatMode, openHistory = false) {
    setHistoryOpen(openHistory && nextMode === 'sidebar');
    if (nextMode !== mode) onModeChange(nextMode);
  }

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || event.isComposing ||
        event.code !== 'KeyC' || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      input.current?.focus({ preventScroll: true });
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, []);

  useEffect(() => {
    if (!focusRef) return;
    focusRef.current = () => input.current?.focus({ preventScroll: true });
    return () => { focusRef.current = undefined; };
  }, [focusRef]);

  function openSidebarOnSend() {
    if (isMini && canSend && !disabled) changeMode('sidebar');
  }

  useLayoutEffect(() => {
    const previous = previousMode.current;
    previousMode.current = mode;
    if (previous === mode) return;
    if (previous === 'mini' && mode === 'sidebar' && !historyOpen) input.current?.focus({ preventScroll: true });
    if (mode !== 'sidebar') return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!reduce && typeof sidebarSurface.current?.animate === 'function') {
      sidebarSurface.current.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 210, easing: modeEasing });
    }
    const log = transcript.current;
    if (log && !log.hidden && typeof log.animate === 'function') {
      log.animate([{ opacity: reduce ? 0.8 : 0.35 }, { opacity: 1 }], { duration: reduce ? 90 : 160, easing: modeEasing, fill: 'backwards' });
    }
  }, [mode, historyOpen]);

  const placeholder = disabled ? disabledReason ?? 'Agent unavailable' : isMini ? miniPlaceholder : 'Ask about this block or the catalog…';
  const issueText = connectionIssue && ISSUE_TEXT[connectionIssue];
  const expandLabel = issueText ? `Expand to sidebar. ${issueText}` : 'Expand to sidebar';
  const composer = (
    <ComposerPrimitive.Root className="ark-assistant__composer" onSubmit={openSidebarOnSend}>
      <label className="ark-assistant__sr" htmlFor={composerId}>Message the Blockbase agent</label>
      <ComposerPrimitive.Input asChild ref={input} id={composerId} placeholder={placeholder} submitMode="enter" disabled={disabled}>
        <textarea rows={isMini ? 1 : 2} maxLength={16_384} aria-keyshortcuts="Alt+C" />
      </ComposerPrimitive.Input>
      {isMini && <kbd className="ark-assistant__key-hint" aria-hidden="true">{shortcutLabel}</kbd>}
      {isMini && (
        <button type="button" className="ark-assistant__expand" aria-label={expandLabel} title={expandLabel}
          data-issue={connectionIssue} onClick={() => changeMode('sidebar')}>
          <PanelRight size={16} aria-hidden="true" />
          {connectionIssue && <span className="ark-assistant__issue" aria-hidden="true" />}
        </button>
      )}
      {canCancel ? (
        <ComposerPrimitive.Cancel className="ark-assistant__send" aria-label="Stop response" title="Stop response">
          <span className="ark-assistant__stop" aria-hidden="true" />
        </ComposerPrimitive.Cancel>
      ) : disabled ? (
        <button type="button" className="ark-assistant__send" aria-label="Send message" title={placeholder} disabled>
          <span className="ark-assistant__arrow" aria-hidden="true" />
        </button>
      ) : (
        <ComposerPrimitive.Send className="ark-assistant__send" aria-label="Send message" title="Send message" onClick={openSidebarOnSend}>
          <span className="ark-assistant__arrow" aria-hidden="true" />
        </ComposerPrimitive.Send>
      )}
    </ComposerPrimitive.Root>
  );

  return (
    <div className="ark-assistant" data-layout={mode}>
      <ThreadPrimitive.Root className="ark-assistant__panel" role="region" aria-label="Blockbase agent"
        onKeyDown={event => {
          if (!isMini && event.key === 'Escape' && !event.nativeEvent.isComposing && !event.defaultPrevented) {
            event.preventDefault();
            changeMode('mini');
          }
        }}>
        {!isMini && <div className="ark-assistant__sidebar-surface" ref={sidebarSurface} aria-hidden="true" />}
        {!isMini && (
          <>
            <header className="ark-assistant__bar">
              <div className="ark-assistant__brand">
                <BlocksLogo className="ark-assistant__mark" />
                <div>
                  <strong>Blockbase agent</strong>
                  {statusLabel && <small className="ark-assistant__status">{statusLabel}</small>}
                  {context && <small>{context}</small>}
                </div>
              </div>
              <div className="ark-assistant__modes" role="group" aria-label="Chat layout">
                {headerActions}
                <button type="button" aria-label="Collapse to bar" title="Collapse to bar" onClick={() => changeMode('mini')}>
                  <Minus size={16} aria-hidden="true" />
                </button>
              </div>
            </header>
            <div className="ark-assistant__history-bar">
              <button type="button" ref={historyButton} aria-expanded={historyOpen} aria-controls={historyOpen ? historyId : undefined}
                onClick={() => setHistoryOpen(!historyOpen)}><History size={15} aria-hidden="true" /> Threads</button>
              {historyOpen && <ConversationHistory id={historyId} {...historyProps} onClose={() => {
                setHistoryOpen(false);
                historyButton.current?.focus();
              }} />}
            </div>
            <div className="ark-assistant__notices" aria-live="polite">{notices}</div>
          </>
        )}

        {!isMini && panelView ? <div className="ark-assistant__panel-view">{panelView}</div> : (
          <ThreadPrimitive.Viewport className="ark-assistant__log" ref={transcript} role="log" aria-label="Conversation"
            hidden={isMini}>
            {!isMini && !messageCount && !sending && (
              <div className="ark-assistant__empty">
                <h2>What are we building?</h2>
                <p>Ask about the block you are viewing or search the catalog.</p>
                {suggestions.map(suggestion => (
                  <button key={suggestion} type="button" disabled={disabled} onClick={() => {
                    aui.composer.setText(suggestion);
                    input.current?.focus();
                  }}>{suggestion}<ArrowUpRight size={14} aria-hidden="true" /></button>
                ))}
              </div>
            )}
            {!isMini && (
              <MessageSlotsContext.Provider value={slots}>
                <ThreadPrimitive.Messages components={messageComponents} />
              </MessageSlotsContext.Provider>
            )}
            {sending && showGenerating && <p className="ark-assistant__waiting" role="status">Generating reply…</p>}
          </ThreadPrimitive.Viewport>
        )}

        <div className="ark-assistant__bottom">
          {!isMini && accessory && <div className="ark-assistant__accessory">{accessory}</div>}
          <div className="ark-assistant__composer-frame">{composer}</div>
          {!isMini && (
            <div className="ark-assistant__below">
              <div className="ark-assistant__composer-options">{composerOptions}</div>
              <span className="ark-assistant__help">
                <button type="button" aria-label="Keyboard shortcuts" aria-describedby={helpId}><HelpCircle size={14} aria-hidden="true" /></button>
                <span id={helpId} role="tooltip" className="ark-assistant__tip">
                  <span><kbd>{shortcutLabel}</kbd> Focus the message box</span>
                  <span><kbd>Shift</kbd> <kbd>Enter</kbd> New line</span>
                  <span><kbd>Esc</kbd> Collapse to bar</span>
                </span>
              </span>
            </div>
          )}
        </div>
      </ThreadPrimitive.Root>
    </div>
  );
}

export default BlockbaseAssistant;
