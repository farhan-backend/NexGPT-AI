import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, ArrowDown, RefreshCw, X } from 'lucide-react';
import type {
  ChatErrorState,
  ChatMessage,
  MapDataPayload,
  MessageFeedback,
  UserSettings,
} from '../types/chat';
import { MessageBubble } from './MessageBubble';

interface ChatWindowProps {
  conversationId?: string | null;
  messages: ChatMessage[];
  isGenerating: boolean;
  error: ChatErrorState | null;
  ttsSettings?: UserSettings;
  onRetry: () => void;
  onDismissError: () => void;
  onEditResend: (messageId: string, newContent: string) => void;
  onRegenerate: (messageId: string) => void;
  onContinue: (messageId: string) => void;
  onFeedback: (messageId: string, feedback: MessageFeedback) => void;
  onPersistMessageContent?: (messageId: string, newContent: string) => void;
  onSelectFollowUp?: (prompt: string) => void;
  onAllowLocation?: (pendingQuery: string) => void;
  onEnterLocationManually?: () => void;
  onDismissLocationPrompt?: (messageId: string) => void;
  onMapDataUpdated?: (messageId: string, updated: MapDataPayload) => void;
}

export const ChatWindow = React.memo(function ChatWindow({
  conversationId,
  messages,
  isGenerating,
  error,
  ttsSettings,
  onRetry,
  onDismissError,
  onEditResend,
  onRegenerate,
  onContinue,
  onFeedback,
  onPersistMessageContent,
  onSelectFollowUp,
  onAllowLocation,
  onEnterLocationManually,
  onDismissLocationPrompt,
  onMapDataUpdated,
}: ChatWindowProps) {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const bottomAnchorRef = useRef<HTMLDivElement | null>(null);
  const shouldAutoScrollRef = useRef(true);
  const prevClientHeightRef = useRef<number>(0);
  const [showScrollDown, setShowScrollDown] = useState(false);

  const handleScroll = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    // Ignore scroll events caused directly by container height resizing (e.g. mobile keyboard open/close)
    if (
      prevClientHeightRef.current > 0 &&
      Math.abs(el.clientHeight - prevClientHeightRef.current) > 2
    ) {
      return;
    }
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distanceFromBottom < 96;
    shouldAutoScrollRef.current = nearBottom;
    setShowScrollDown(!nearBottom && el.scrollHeight > el.clientHeight + 160);
  }, []);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'smooth') => {
    shouldAutoScrollRef.current = true;
    setShowScrollDown(false);
    const el = scrollContainerRef.current;
    if (behavior === 'auto' && el) {
      el.scrollTop = el.scrollHeight;
      return;
    }
    bottomAnchorRef.current?.scrollIntoView({ behavior, block: 'end' });
  }, []);

  // Keep latest messages pinned above the composer when the viewport resizes (keyboard open/close or multiline composer)
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    prevClientHeightRef.current = el.clientHeight;

    const handleContainerResize = () => {
      const nextHeight = el.clientHeight;
      if (nextHeight <= 0) return;

      if (shouldAutoScrollRef.current) {
        el.scrollTop = el.scrollHeight;
        setShowScrollDown(false);
      } else {
        const distanceFromBottom = el.scrollHeight - el.scrollTop - nextHeight;
        setShowScrollDown(distanceFromBottom >= 96 && el.scrollHeight > nextHeight + 160);
      }
      prevClientHeightRef.current = nextHeight;
    };

    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(handleContainerResize);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Reset scroll anchor to latest message when switching conversations
  useEffect(() => {
    shouldAutoScrollRef.current = true;
    setShowScrollDown(false);
    const rafId = window.requestAnimationFrame(() => {
      const el = scrollContainerRef.current;
      if (el) {
        el.scrollTop = el.scrollHeight;
      }
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [conversationId]);

  useEffect(() => {
    if (shouldAutoScrollRef.current) {
      if (isGenerating && scrollContainerRef.current) {
        scrollContainerRef.current.scrollTop = scrollContainerRef.current.scrollHeight;
      } else {
        bottomAnchorRef.current?.scrollIntoView({
          behavior: 'smooth',
          block: 'end',
        });
      }
    }
  }, [messages, error, isGenerating]);

  const latestAssistantId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'assistant') {
        return messages[i].id;
      }
    }
    return undefined;
  }, [messages]);

  return (
    <div className="relative flex-1 min-h-0 overflow-hidden [contain:layout_style]">
      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        role="log"
        aria-live="polite"
        aria-relevant="additions text"
        className="h-full overflow-y-auto overscroll-contain px-3.5 pb-4 pt-4 sm:px-6 sm:pb-6"
      >
        <div className="mx-auto w-full max-w-[48rem]">
          {messages.map((message) => (
            <MessageBubble
              key={message.id}
              message={message}
              isLatestAssistant={message.id === latestAssistantId}
              isGenerating={isGenerating}
              ttsSettings={ttsSettings}
              onEditResend={onEditResend}
              onRegenerate={onRegenerate}
              onContinue={onContinue}
              onFeedback={onFeedback}
              onPersistMessageContent={onPersistMessageContent}
              onSelectFollowUp={onSelectFollowUp}
              onAllowLocation={onAllowLocation}
              onEnterLocationManually={onEnterLocationManually}
              onDismissLocationPrompt={onDismissLocationPrompt}
              onMapDataUpdated={onMapDataUpdated}
            />
          ))}

          {error && (
            <div
              role="alert"
              className="my-4 flex flex-col gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--danger-soft)] p-4 text-sm text-[var(--text-primary)] sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="flex items-start gap-2.5">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--danger)]" />
                <p className="leading-relaxed">{error.message}</p>
              </div>
              <div className="flex shrink-0 items-center gap-2 self-end sm:self-center">
                {error.retryable && (
                  <button
                    type="button"
                    onClick={onRetry}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-[var(--text-primary)] px-3.5 py-1.5 text-xs font-medium text-[var(--bg-main)] whitespace-nowrap transition-opacity hover:opacity-90"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    <span>Retry</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={onDismissError}
                  aria-label="Dismiss error"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-full text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
          )}

          <div ref={bottomAnchorRef} className="h-4 scroll-mb-6 sm:h-6" />
        </div>
      </div>

      {showScrollDown && (
        <button
          type="button"
          onClick={() => scrollToBottom('smooth')}
          aria-label="Scroll to latest message"
          className="absolute bottom-5 left-1/2 z-10 inline-flex h-9 w-9 -translate-x-1/2 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-main)] text-[var(--text-secondary)] shadow-md transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <ArrowDown className="h-4 w-4" />
        </button>
      )}
    </div>
  );
});
