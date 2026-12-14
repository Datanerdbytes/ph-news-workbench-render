'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Loader2,
  SendHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import { cn } from 'cn';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { focusFirstIn, trapTabFocus } from '@/lib/dialog-a11y';

type ChatMessage = { role: 'user' | 'assistant'; content: string };

const SUGGESTIONS = ['Make it shorter', 'More engaging', 'Add hashtags'];

const PANEL_ID = 'ask-ai-panel';

export function AssistantChat({
  draft = '',
  storyId,
  onDraftChange,
  contextLabel,
  disabled = false,
  revision = 0,
}: {
  draft?: string;
  storyId?: number;
  onDraftChange?: (text: string, baseDraft: string) => boolean | void;
  /** Tells the model what it is editing, e.g. "reel caption (2,200 character limit)". */
  contextLabel?: string;
  /** Blocks new requests while a submit owns the draft it would rewrite. */
  disabled?: boolean;
  /**
   * Bumped whenever the composer is replaced or reset. A reply that outlives
   * its composer must not fill the next post's field with old copy.
   */
  revision?: number;
}) {
  // Composer pages (onDraftChange present) always work in draft mode: the
  // reply populates the field — including when it starts empty ("write me a
  // caption"). Pages without a field (Stories) are general chat. The input is
  // enabled in every mode; the old "disabled until a draft exists" bug stays
  // fixed.
  const chatMode = !onDraftChange;
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  // The draft the edit request was based on; a reply must not overwrite a
  // field that moved on (cleared after a submit, or edited meanwhile).
  // Updated synchronously during render: an async reply continuation can read
  // draftRef in the same tick the parent commits a cleared/edited draft,
  // before ANY effect (passive or layout) flushes. Assigning in render keeps
  // the ref current at that read, so a stale draft can't match baseDraft.
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const revisionRef = useRef(revision);
  // Synced in a layout effect: a composer replacement queued in the same tick
  // as a reply's continuation must be visible to the check that decides
  // whether the reply still belongs to this composer, and a passive effect
  // can run after that continuation reads the ref.
  useLayoutEffect(() => {
    revisionRef.current = revision;
  }, [revision]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  // The FAB stays mounted (hidden while the dialog is open) so focus can
  // return to it on close instead of dropping to <body>.
  const fabRef = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);

  useEffect(() => {
    setMessages([]);
    setInput('');
  }, [storyId]);

  useEffect(() => {
    if (!open || !scrollRef.current) return;
    scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [messages, busy, open]);

  // Chromium clears focus when the focused suggestion button unmounts (the
  // first message hides the suggestions), leaving the panel's Escape handler
  // with focus on <body> and ignoring the key. Recover only when focus was
  // lost entirely and no modal is open: the schedule retry's dialog owns the
  // interaction while it is up, even in the instant its focus management has
  // not landed yet.
  useEffect(() => {
    if (!open) return;
    if (document.querySelector('[aria-modal="true"]')) return;
    if (!document.activeElement || document.activeElement === document.body) {
      closeRef.current?.focus();
    }
  }, [messages, open]);

  // Move focus into the dialog on open; restore it to the FAB on close.
  useEffect(() => {
    if (open) {
      wasOpen.current = true;
      if (panelRef.current) focusFirstIn(panelRef.current);
      return;
    }
    if (!wasOpen.current) return;
    wasOpen.current = false;
    fabRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;

    function onKeyDown(event: KeyboardEvent) {
      // Another modal (the schedule retry) can take focus while this panel is
      // open; it owns Escape and Tab until it closes, or its Cancel would be
      // unreachable.
      if (!panelRef.current?.contains(document.activeElement)) return;
      if (event.key === 'Escape') {
        setOpen(false);
        return;
      }
      if (panelRef.current) trapTabFocus(panelRef.current, event);
    }

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  async function send(message: string) {
    const text = message.trim();
    if (!text || busy || disabled) return;
    const baseDraft = draft;
    const baseRevision = revision;

    setMessages((history) => [...history, { role: 'user', content: text }]);
    setInput('');
    setBusy(true);

    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: text, draft, context: contextLabel }),
      });
      const data = await res.json();
      if (!res.ok || !data.text) {
        throw new Error(
          data.error ??
            (chatMode
              ? 'The assistant could not respond.'
              : 'The assistant could not revise the text.')
        );
      }
      if (chatMode) {
        setMessages((history) => [
          ...history,
          { role: 'assistant', content: data.text },
        ]);
      } else {
        // A reply that outlived its composer must not refill a field the user
        // cleared or rewrote, or the next post's field after a reset; say so
        // instead of reporting a phantom update.
        const composerReset = revisionRef.current !== baseRevision;
        const draftMoved = draftRef.current !== baseDraft;
        const applied =
          composerReset || draftMoved
            ? false
            : onDraftChange(data.text, baseDraft);
        setMessages((history) => [
          ...history,
          {
            role: 'assistant',
            content:
              applied === false
                ? composerReset
                  ? 'The composer was reset while the revision ran, so it was not applied. Ask again for the new post.'
                  : draftMoved
                    ? 'The field changed while the revision ran, so it was not applied. Ask again when the field is free.'
                    : 'The revision finished while the field was busy with another submit, so it was not applied. Ask again when it is free.'
                : 'Draft updated. The revision is in the draft panel.',
          },
        ]);
      }
    } catch (error) {
      setMessages((history) => [
        ...history,
        {
          role: 'assistant',
          content:
            error instanceof Error ? error.message : 'The revision failed.',
        },
      ]);
    } finally {
      setBusy(false);
    }
  }

  function submit(event: React.FormEvent) {
    event.preventDefault();
    send(input);
  }

  return (
    <>
      <button
        type="button"
        ref={fabRef}
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        className={cn(
          "group fixed bottom-5 right-5 z-[60] flex items-center gap-2.5 rounded-full border border-ink/10 bg-ink py-1.5 pl-1.5 pr-2.5 text-paper shadow-paper-sm transition-all hover:-translate-y-0.5 hover:shadow-paper focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 sm:pr-4",
          open && "hidden"
        )}
      >
        <span className="grid size-9 place-items-center rounded-full bg-brand">
          <Sparkles className="size-4" aria-hidden />
        </span>
        <span className="hidden text-[13px] font-semibold sm:block">
          Ask AI
        </span>
        <span className="sr-only sm:hidden">Open the AI assistant</span>
      </button>

      {open && (
        <div className="fixed inset-x-3 bottom-3 z-[60] sm:inset-x-auto sm:bottom-5 sm:right-5 sm:w-[392px]">
          <section
            id={PANEL_ID}
            ref={panelRef}
            role="dialog"
            aria-label="AI assistant"
            className="flex max-h-[min(72vh,600px)] flex-col overflow-hidden rounded-xl border border-border/80 bg-card paper-shadow"
          >
            <header className="flex items-center justify-between gap-3 border-b border-border/70 px-4 py-3">
              <div className="flex min-w-0 items-center gap-2.5">
                <span className="grid size-8 shrink-0 place-items-center rounded-full bg-ink text-paper">
                  <Sparkles className="size-4 text-brand" aria-hidden />
                </span>
                <div className="min-w-0 leading-none">
                  <p className="truncate text-sm font-semibold">
                    AI assistant
                  </p>
                  <p className="mt-1 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                    <span className="size-1.5 rounded-full bg-brand" aria-hidden />
                    {chatMode
                      ? 'General chat'
                      : draft.trim()
                        ? 'Draft in context'
                        : 'Ready to write'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                ref={closeRef}
                onClick={() => setOpen(false)}
                aria-label="Close assistant"
                className="tap-target grid size-8 shrink-0 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
              >
                <X className="size-4" aria-hidden />
              </button>
            </header>

            <div
              ref={scrollRef}
              className="min-h-[180px] flex-1 space-y-2.5 overflow-y-auto overscroll-contain px-4 py-4"
            >
                  {!messages.length && (
                <div className="rounded-lg border border-dashed border-border bg-muted/30 p-3">
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {chatMode
                      ? 'Ask anything — story ideas, hooks, caption lines, posting questions. Replies appear right here.'
                      : draft.trim()
                        ? 'Ask for a rewrite of the current draft. The text updates in place — nothing is published from here.'
                        : 'Ask me to write it for you — the reply lands straight in the field. Nothing is published from here.'}
                  </p>
                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    {(chatMode
                      ? [
                          'Give me story ideas',
                          'Write a short hook',
                          'What makes a good story?',
                        ]
                      : SUGGESTIONS
                    ).map((suggestion) => (
                      <button
                        key={suggestion}
                        type="button"
                        onClick={() => send(suggestion)}
                        disabled={busy || disabled}
                        className="rounded-full border border-border bg-background px-3 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:border-brand/30 hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
                      >
                        {suggestion}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {messages.map((message, index) => (
                <div
                  key={index}
                  className={cn(
                    'flex',
                    message.role === 'user' ? 'justify-end' : 'justify-start'
                  )}
                >
                  <p
                    className={cn(
                      'max-w-[85%] rounded-2xl px-3 py-2 text-xs leading-relaxed',
                      message.role === 'user'
                        ? 'rounded-br-sm bg-ink text-paper'
                        : 'rounded-bl-sm border border-border/70 bg-background text-foreground'
                    )}
                  >
                    {message.content}
                  </p>
                </div>
              ))}

              {busy && (
                <div className="flex justify-start">
                  <span
                    role="status"
                    className="inline-flex items-center gap-1.5 rounded-2xl rounded-bl-sm border border-border/70 bg-background px-3 py-2 text-xs text-muted-foreground"
                  >
                    <Loader2 className="size-3.5 animate-spin" aria-hidden />
                    {chatMode
                      ? 'Thinking…'
                      : draft.trim()
                        ? 'Revising…'
                        : 'Writing…'}
                  </span>
                </div>
              )}
            </div>

            <form
              onSubmit={submit}
              className="border-t border-border/60 bg-muted/30 p-3"
            >
              <div className="flex items-center gap-2">
                <Input
                  value={input}
                  onChange={(event) => setInput(event.target.value)}
                  placeholder={
                    chatMode
                      ? 'Ask anything…'
                      : draft.trim()
                        ? 'Rewrite — shorter, warmer, add hashtags…'
                        : 'Ask me to write it for you…'
                  }
                  aria-label={
                    chatMode
                      ? 'Message the assistant'
                      : 'Ask the assistant to write or revise'
                  }
                  className="h-9 bg-background"
                  disabled={busy || disabled}
                />
                <Button
                  type="submit"
                  size="sm"
                  className="h-9 px-3"
                  disabled={!input.trim() || busy || disabled}
                  aria-label={chatMode ? 'Send message' : 'Send revision request'}
                >
                  {busy ? (
                    <Loader2 className="size-4 animate-spin" aria-hidden />
                  ) : (
                    <SendHorizontal className="size-4" aria-hidden />
                  )}
                </Button>
              </div>
              <p className="mt-2 text-[10px] text-muted-foreground">
                {chatMode
                  ? 'Replies stay in this chat. Nothing is sent to Facebook.'
                  : 'Writes into the field. Nothing is sent to Facebook.'}
              </p>
            </form>
          </section>
        </div>
      )}
    </>
  );
}
