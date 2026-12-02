import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  FileSpreadsheet,
  FileText,
  Film,
  Image as ImageIcon,
  Loader2,
  Pause,
  Play,
  Presentation,
  RotateCcw,
  Square,
  Volume2,
} from 'lucide-react';
import {
  resolveVoiceProfileForModel,
  ttsController,
  useTTSState,
} from '../services/ttsService';
import type {
  ChatMessage,
  MapDataPayload,
  MessageAttachmentSummary,
  MessageFeedback,
  UserSettings,
} from '../types/chat';
import { InteractiveMapCard } from './InteractiveMapCard';
import { LinkSourceCards } from './LinkSourceCards';
import { LocationPermissionCard } from './LocationPermissionCard';
import { MarkdownRenderer } from './MarkdownRenderer';
import { MessageActions } from './MessageActions';
import { NexGPTLogo } from './NexGPTLogo';

interface MessageBubbleProps {
  message: ChatMessage;
  isLatestAssistant: boolean;
  isGenerating: boolean;
  ttsSettings?: Partial<UserSettings>;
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

function formatFileSize(bytes: number): string {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

function getDocumentIcon(fileName: string, fileType: string) {
  const lower = (fileName + ' ' + fileType).toLowerCase();
  if (lower.endsWith('.pdf') || lower.includes('application/pdf')) {
    return (
      <span className="inline-flex h-6 items-center justify-center rounded-md bg-rose-500/15 px-1.5 text-[10px] font-bold tracking-wide text-rose-600 dark:bg-rose-500/20 dark:text-rose-400 shrink-0">
        PDF
      </span>
    );
  }
  if (lower.includes('sheet') || lower.includes('excel') || lower.endsWith('.xlsx') || lower.endsWith('.xls') || lower.endsWith('.csv')) {
    return <FileSpreadsheet className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />;
  }
  if (lower.includes('presentation') || lower.includes('powerpoint') || lower.endsWith('.pptx') || lower.endsWith('.ppt')) {
    return <Presentation className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />;
  }
  return <FileText className="h-4 w-4 text-[var(--accent)] shrink-0" />;
}

function MessageAttachmentsList({
  attachments,
}: {
  attachments: MessageAttachmentSummary[];
}) {
  if (!attachments || attachments.length === 0) return null;

  return (
    <div className="mb-2 flex flex-wrap justify-end gap-2">
      {attachments.map((att) => {
        if (att.category === 'image' && att.previewUrl) {
          return (
            <div
              key={att.attachmentId}
              className="group/att relative overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
            >
              <img
                src={att.previewUrl}
                alt={att.fileName}
                className="h-28 w-28 sm:h-36 sm:w-36 object-cover"
              />
              <div className="bg-black/60 px-2 py-1 text-[10px] text-white truncate max-w-[7rem] sm:max-w-[9rem]">
                {att.fileName}
              </div>
            </div>
          );
        }

        return (
          <div
            key={att.attachmentId}
            className="flex items-center gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-3 py-2 text-xs text-[var(--text-primary)] max-w-[16rem]"
          >
            {att.category === 'image' ? (
              <ImageIcon className="h-4 w-4 text-sky-500 shrink-0" />
            ) : att.category === 'video' ? (
              <Film className="h-4 w-4 text-purple-500 shrink-0" />
            ) : (
              getDocumentIcon(att.fileName, att.fileType)
            )}
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium">{att.fileName}</div>
              <div className="text-[11px] text-[var(--text-secondary)] truncate">
                {att.summaryPreview || formatFileSize(att.fileSize)}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/**
 * Strips any serialized `[Attached Files: ...]` header added for Firestore persistence
 * if structured attachments are already displayed or extracts attachment badges from stored text.
 */
function parseStoredUserContent(rawContent: string): {
  cleanText: string;
  inlineAttachedHeader: string | null;
} {
  const match = /^\[Attached:\s*([^\]]+)\]\n\n([\s\S]*)$/.exec(rawContent);
  if (match) {
    return {
      inlineAttachedHeader: match[1].trim(),
      cleanText: match[2].trim(),
    };
  }
  return {
    cleanText: rawContent,
    inlineAttachedHeader: null,
  };
}

export const MessageBubble = React.memo(function MessageBubble({
  message,
  isLatestAssistant,
  isGenerating,
  ttsSettings,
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
}: MessageBubbleProps) {
  const [isEditing, setIsEditing] = useState(false);
  const [draft, setDraft] = useState(message.content);
  const editTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const ttsState = useTTSState(message.role === 'assistant' ? message.id : undefined);

  useEffect(() => {
    if (isEditing && editTextareaRef.current) {
      const el = editTextareaRef.current;
      el.focus();
      el.style.height = 'auto';
      el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
      el.setSelectionRange(el.value.length, el.value.length);
    }
  }, [isEditing]);

  const handleStartEdit = () => {
    const { cleanText } = parseStoredUserContent(message.content);
    setDraft(cleanText);
    setIsEditing(true);
  };

  const handleCancelEdit = () => {
    setIsEditing(false);
    setDraft(message.content);
  };

  const handleSubmitEdit = () => {
    const trimmed = draft.trim();
    if (!trimmed) return;
    setIsEditing(false);
    onEditResend(message.id, trimmed);
  };

  if (message.role === 'user') {
    const { cleanText, inlineAttachedHeader } = parseStoredUserContent(message.content);

    return (
      <article className="group flex justify-end py-3" aria-label="Your message">
        <div className="w-full max-w-[88%] sm:max-w-[76%]">
          {isEditing ? (
            <div className="rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-3">
              <textarea
                ref={editTextareaRef}
                value={draft}
                onChange={(e) => {
                  const target = e.target;
                  const nextVal = target.value;
                  const isShrinking = nextVal.length < draft.length;
                  setDraft(nextVal);
                  if (!isShrinking) {
                    if (target.scrollHeight > target.clientHeight) {
                      target.style.height = `${Math.min(target.scrollHeight, 240)}px`;
                    }
                  } else {
                    requestAnimationFrame(() => {
                      target.style.height = 'auto';
                      target.style.height = `${Math.min(target.scrollHeight, 240)}px`;
                    });
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    handleCancelEdit();
                  } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    handleSubmitEdit();
                  }
                }}
                aria-label="Edit message"
                rows={2}
                className="w-full resize-none bg-transparent text-[0.95rem] leading-relaxed text-[var(--text-primary)] outline-none"
              />
              <div className="mt-2.5 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={handleCancelEdit}
                  className="rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] whitespace-nowrap shrink-0"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleSubmitEdit}
                  disabled={!draft.trim()}
                  className="rounded-lg bg-[#2563eb] px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[#1d4ed8] disabled:opacity-40 whitespace-nowrap shrink-0"
                >
                  Send
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col items-end">
              {message.attachments && message.attachments.length > 0 ? (
                <MessageAttachmentsList attachments={message.attachments} />
              ) : inlineAttachedHeader ? (
                <div className="mb-1.5 inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-2.5 py-1 text-xs text-[var(--text-secondary)]">
                  <FileText className="h-3.5 w-3.5 text-[var(--accent)] shrink-0" />
                  <span className="truncate max-w-[16rem]">{inlineAttachedHeader}</span>
                </div>
              ) : null}

              {cleanText && (
                <div className="rounded-2xl rounded-tr-md bg-[#2563eb] px-4 py-2.5 text-[0.96875rem] leading-relaxed text-white shadow-2xs whitespace-pre-wrap nexgpt-normal-wrap">
                  {cleanText}
                </div>
              )}
              <MessageActions
                role="user"
                content={cleanText || message.content}
                isGenerating={isGenerating}
                onEdit={handleStartEdit}
              />
            </div>
          )}
        </div>
      </article>
    );
  }

  const hasLinkSources = Boolean(message.linkSources && message.linkSources.length > 0);
  const hasMapData = Boolean(message.mapData);
  const hasLocationPrompt = Boolean(message.locationPrompt && !message.locationPrompt.dismissed);
  const isTtsEnabled = ttsSettings?.ttsEnabled !== false;
  const hasReadableText = Boolean(!message.isStreaming && message.content && message.content.trim().length > 0);
  const assignedVoice = resolveVoiceProfileForModel(message.model, ttsSettings);

  const handlePrimarySpeakerClick = () => {
    if (!hasReadableText) return;
    if (ttsState.status === 'loading') {
      ttsController.stop();
      return;
    }
    if (ttsState.status === 'playing') {
      ttsController.pause();
      return;
    }
    if (ttsState.status === 'paused') {
      ttsController.resume();
      return;
    }
    void ttsController.play({
      messageId: message.id,
      rawContent: message.content,
      modelId: message.model,
      settings: ttsSettings,
    });
  };

  const handleStopSpeech = () => {
    ttsController.stop();
  };

  const handleReplaySpeech = () => {
    if (!hasReadableText) return;
    void ttsController.replay({
      messageId: message.id,
      rawContent: message.content,
      modelId: message.model,
      settings: ttsSettings,
    });
  };

  const renderSpeakerControlCluster = () => {
    if (!isTtsEnabled || !hasReadableText) return null;

    const status = ttsState.status;
    const isActiveOrError =
      status === 'loading' || status === 'playing' || status === 'paused' || status === 'error';

    return (
      <div className="flex items-center gap-1 shrink-0">
        {(status === 'playing' || status === 'paused') && (
          <>
            <button
              type="button"
              onClick={handleReplaySpeech}
              title="Replay response from start"
              aria-label="Replay response from start"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] touch-manipulation"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={handleStopSpeech}
              title="Stop reading aloud"
              aria-label="Stop reading aloud"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--danger)] touch-manipulation"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
            </button>
          </>
        )}

        {status === 'error' && (
          <button
            type="button"
            onClick={handleReplaySpeech}
            title={ttsState.errorMessage || 'Audio playback failed. Tap to retry.'}
            aria-label="Retry reading response aloud"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--danger)] transition-colors hover:bg-[var(--danger-soft)] touch-manipulation"
          >
            <AlertCircle className="h-4 w-4" />
          </button>
        )}

        <button
          type="button"
          onClick={handlePrimarySpeakerClick}
          title={
            status === 'loading'
              ? `Preparing ${assignedVoice.name} voice... Tap to cancel`
              : status === 'playing'
              ? `Pause reading (${assignedVoice.name} voice)`
              : status === 'paused'
              ? `Resume reading (${assignedVoice.name} voice)`
              : status === 'error'
              ? 'Retry reading aloud'
              : `Read aloud (${assignedVoice.name} voice)`
          }
          aria-label={
            status === 'loading'
              ? 'Loading speech audio, tap to cancel'
              : status === 'playing'
              ? 'Pause reading response aloud'
              : status === 'paused'
              ? 'Resume reading response aloud'
              : 'Read response aloud'
          }
          aria-pressed={status === 'playing' || status === 'paused'}
          className={`inline-flex h-8 w-8 items-center justify-center rounded-lg transition-colors touch-manipulation ${
            isActiveOrError
              ? 'bg-[var(--accent-soft)] text-[var(--accent)] hover:opacity-90'
              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
          }`}
        >
          {status === 'loading' ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : status === 'playing' ? (
            <Pause className="h-4 w-4 fill-current" />
          ) : status === 'paused' ? (
            <Play className="h-4 w-4 fill-current" />
          ) : (
            <Volume2 className="h-4 w-4" />
          )}
        </button>
      </div>
    );
  };

  return (
    <article
      className="group flex flex-col gap-2 py-4 sm:flex-row sm:items-start sm:gap-3.5"
      aria-label="NexGPT AI response"
    >
      {/* Mobile compact brand row with top-right speaker button / Desktop avatar column */}
      <div className="flex items-center justify-between gap-2 sm:mt-0.5 sm:shrink-0">
        <div className="flex items-center gap-2">
          <NexGPTLogo size={26} />
          <span className="text-xs font-semibold text-[var(--text-secondary)] sm:hidden">
            NexGPT AI
          </span>
        </div>
        <div className="sm:hidden">{renderSpeakerControlCluster()}</div>
      </div>

      <div className="min-w-0 w-full flex-1">
        {/* Desktop top-right speaker bar aligned above response content */}
        {isTtsEnabled && hasReadableText && (
          <div className="hidden sm:flex items-center justify-end mb-1 -mt-1">
            {renderSpeakerControlCluster()}
          </div>
        )}

        {message.isStreaming && !message.content && !hasMapData && !hasLinkSources ? (
          message.statusMessage ? (
            <div
              className="inline-flex items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-3 py-1.5 text-xs text-[var(--text-secondary)]"
              role="status"
              aria-live="polite"
            >
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
              <span>{message.statusMessage}</span>
            </div>
          ) : (
            <div
              className="flex h-7 items-center gap-1.5"
              role="status"
              aria-label="Generating response"
            >
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--text-secondary)]" />
              <span
                className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--text-secondary)]"
                style={{ animationDelay: '150ms' }}
              />
              <span
                className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--text-secondary)]"
                style={{ animationDelay: '300ms' }}
              />
            </div>
          )
        ) : (
          <>
            {hasLinkSources && message.linkSources && (
              <LinkSourceCards sources={message.linkSources} />
            )}

            {message.content.trim().length > 0 && (
              <MarkdownRenderer
                content={message.content}
                messageId={message.id}
                isStreaming={message.isStreaming}
                onUpdateMessageContent={
                  onPersistMessageContent
                    ? (newContent) => onPersistMessageContent(message.id, newContent)
                    : undefined
                }
                onSelectFollowUp={!isGenerating ? onSelectFollowUp : undefined}
              />
            )}

            {message.isStreaming && message.content.trim().length > 0 && (
              <span
                aria-hidden="true"
                className="ml-0.5 inline-block h-4 w-1.5 translate-y-0.5 animate-pulse rounded-xs bg-[var(--accent)]"
              />
            )}

            {hasLocationPrompt && message.locationPrompt && (
              <LocationPermissionCard
                prompt={message.locationPrompt}
                onAllowLocation={(q) => onAllowLocation?.(q)}
                onEnterManually={() => onEnterLocationManually?.()}
                onDismiss={() => onDismissLocationPrompt?.(message.id)}
              />
            )}

            {hasMapData && message.mapData && (
              <InteractiveMapCard
                mapData={message.mapData}
                onMapDataUpdated={(updated) => onMapDataUpdated?.(message.id, updated)}
              />
            )}
          </>
        )}

        {message.isStopped && !message.isStreaming && (
          <p className="mt-2 text-xs text-[var(--text-secondary)]">
            Generation stopped. You can continue generating or regenerate this response.
          </p>
        )}

        {!message.isStreaming && (message.content || hasMapData || hasLinkSources) && (
          <MessageActions
            role="assistant"
            content={message.content}
            feedback={message.feedback ?? null}
            isLatestAssistant={isLatestAssistant}
            isGenerating={isGenerating}
            onRegenerate={() => onRegenerate(message.id)}
            onContinue={isLatestAssistant && message.content ? () => onContinue(message.id) : undefined}
            onFeedback={(fb) => onFeedback(message.id, fb)}
          />
        )}
      </div>
    </article>
  );
});

