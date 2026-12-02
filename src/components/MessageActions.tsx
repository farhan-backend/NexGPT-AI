import { useState } from 'react';
import {
  Check,
  Copy,
  CornerDownRight,
  Pencil,
  RefreshCw,
  ThumbsDown,
  ThumbsUp,
} from 'lucide-react';
import type { MessageFeedback, MessageRole } from '../types/chat';

interface MessageActionsProps {
  role: MessageRole;
  content: string;
  feedback?: MessageFeedback;
  isLatestAssistant?: boolean;
  isGenerating?: boolean;
  onEdit?: () => void;
  onRegenerate?: () => void;
  onContinue?: () => void;
  onFeedback?: (feedback: MessageFeedback) => void;
}

export function MessageActions({
  role,
  content,
  feedback = null,
  isLatestAssistant = false,
  isGenerating = false,
  onEdit,
  onRegenerate,
  onContinue,
  onFeedback,
}: MessageActionsProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = content;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  };

  const visibilityClass =
    isLatestAssistant || feedback !== null
      ? 'opacity-100'
      : 'opacity-100 md:opacity-0 md:group-hover:opacity-100 focus-within:opacity-100';

  const baseBtn =
    'inline-flex h-8 items-center justify-center gap-1.5 rounded-lg px-2 text-xs text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:pointer-events-none disabled:opacity-40 whitespace-nowrap shrink-0';

  if (role === 'user') {
    return (
      <div
        className={`mt-1.5 flex items-center justify-end gap-1 transition-opacity duration-150 ${visibilityClass}`}
      >
        <button
          type="button"
          onClick={handleCopy}
          aria-label={copied ? 'Message copied' : 'Copy message'}
          title="Copy message"
          className={baseBtn}
        >
          {copied ? (
            <Check className="h-3.5 w-3.5 text-[var(--accent)]" />
          ) : (
            <Copy className="h-3.5 w-3.5" />
          )}
        </button>
        {onEdit && (
          <button
            type="button"
            onClick={onEdit}
            disabled={isGenerating}
            aria-label="Edit and resend message"
            title="Edit message"
            className={baseBtn}
          >
            <Pencil className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    );
  }

  return (
    <div
      className={`mt-2 flex flex-wrap items-center gap-1 transition-opacity duration-150 ${visibilityClass}`}
    >
      <button
        type="button"
        onClick={handleCopy}
        aria-label={copied ? 'Response copied' : 'Copy response'}
        title="Copy response"
        className={baseBtn}
      >
        {copied ? (
          <>
            <Check className="h-3.5 w-3.5 text-[var(--accent)]" />
            <span className="text-[var(--accent)]">Copied</span>
          </>
        ) : (
          <Copy className="h-3.5 w-3.5" />
        )}
      </button>

      {onRegenerate && (
        <button
          type="button"
          onClick={onRegenerate}
          disabled={isGenerating}
          aria-label="Regenerate response"
          title="Regenerate response"
          className={baseBtn}
        >
          <RefreshCw className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">Regenerate</span>
        </button>
      )}

      {onContinue && (
        <button
          type="button"
          onClick={onContinue}
          disabled={isGenerating}
          aria-label="Continue generating"
          title="Continue generating"
          className={baseBtn}
        >
          <CornerDownRight className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">Continue</span>
        </button>
      )}

      {onFeedback && (
        <div className="ml-0.5 flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => onFeedback(feedback === 'up' ? null : 'up')}
            aria-label="Good response"
            aria-pressed={feedback === 'up'}
            title="Good response"
            className={`${baseBtn} ${
              feedback === 'up' ? 'bg-[var(--accent-soft)] text-[var(--accent)]' : ''
            }`}
          >
            <ThumbsUp className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onFeedback(feedback === 'down' ? null : 'down')}
            aria-label="Needs improvement"
            aria-pressed={feedback === 'down'}
            title="Needs improvement"
            className={`${baseBtn} ${
              feedback === 'down' ? 'bg-[var(--danger-soft)] text-[var(--danger)]' : ''
            }`}
          >
            <ThumbsDown className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
