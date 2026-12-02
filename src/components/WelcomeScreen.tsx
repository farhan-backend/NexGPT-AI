import React, { useEffect, useState } from 'react';
import { ArrowUpRight, EyeOff, ShieldAlert } from 'lucide-react';
import {
  formatPersonalizedGreeting,
  msUntilNextGreetingBoundary,
} from '../utils/greeting';
import { NexGPTLogo } from './NexGPTLogo';

interface WelcomeScreenProps {
  userName?: string | null;
  onSelectPrompt: (prompt: string) => void;
  disabled?: boolean;
  isIncognitoMode?: boolean;
  onToggleIncognito?: () => void;
}

interface WelcomeSuggestionCard {
  id: string;
  icon: string;
  label: string;
  promptText: string;
}

const SUGGESTION_CARDS: readonly WelcomeSuggestionCard[] = [
  {
    id: 'explain',
    icon: '📚',
    label: 'Explain something complicated.',
    promptText: 'Explain something complicated.',
  },
  {
    id: 'write',
    icon: '✍️',
    label: 'Help me write something.',
    promptText: 'Help me write something.',
  },
  {
    id: 'maps_navigation',
    icon: '🗺️',
    label: 'Find places & plan a route.',
    promptText: 'Find top-rated coffee shops near me.',
  },
  {
    id: 'programming',
    icon: '💻',
    label: 'Help me with programming.',
    promptText: 'Help me with programming.',
  },
];

export const WelcomeScreen = React.memo(function WelcomeScreen({
  userName,
  onSelectPrompt,
  disabled = false,
  isIncognitoMode = false,
  onToggleIncognito,
}: WelcomeScreenProps) {
  const [now, setNow] = useState<Date>(() => new Date());

  useEffect(() => {
    if (isIncognitoMode) return;

    let boundaryTimerId: ReturnType<typeof setTimeout> | undefined;

    const scheduleNextBoundary = () => {
      if (boundaryTimerId !== undefined) {
        clearTimeout(boundaryTimerId);
      }
      const delay = msUntilNextGreetingBoundary(new Date());
      boundaryTimerId = setTimeout(() => {
        setNow(new Date());
        scheduleNextBoundary();
      }, delay);
    };

    const syncClock = () => {
      setNow(new Date());
      scheduleNextBoundary();
    };

    scheduleNextBoundary();
    const intervalId = setInterval(() => {
      setNow(new Date());
    }, 30000);

    const handleVisibilityChange = () => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        syncClock();
      }
    };

    window.addEventListener('focus', syncClock);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      if (boundaryTimerId !== undefined) {
        clearTimeout(boundaryTimerId);
      }
      clearInterval(intervalId);
      window.removeEventListener('focus', syncClock);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [isIncognitoMode]);

  const greetingHeading = formatPersonalizedGreeting(userName, now);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain px-4 py-6 sm:px-6 sm:py-10">
      <div className="m-auto w-full max-w-[42rem] text-center">
        {isIncognitoMode ? (
          <>
            <div className="mb-5 flex justify-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-sidebar)] text-[var(--accent)] shadow-xs">
                <EyeOff className="h-6 w-6" />
              </div>
            </div>

            <div className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-3 py-1 text-xs font-medium text-[var(--text-secondary)]">
              <span>Temporary Private Session</span>
            </div>

            <h1
              className="mt-3 text-2xl font-semibold tracking-tight text-[var(--text-primary)] sm:text-[1.875rem]"
              style={{ textWrap: 'balance' }}
            >
              Incognito Chat
            </h1>

            <div className="mx-auto mt-4 max-w-lg rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-4 text-left text-xs leading-relaxed text-[var(--text-secondary)]">
              <div className="flex items-start gap-2.5">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent)]" />
                <div className="space-y-1.5">
                  <p className="font-medium text-[var(--text-primary)]">
                    This conversation won&apos;t be saved to your account history.
                  </p>
                  <p>
                    Incognito chats do not appear in your sidebar, cannot be pinned, and are excluded from conversation search. The AI provider still processes requests to generate responses, and any temporary file attachments, image uploads, or location data are excluded from saved history.
                  </p>
                </div>
              </div>
            </div>

            {onToggleIncognito && (
              <div className="mt-4">
                <button
                  type="button"
                  onClick={onToggleIncognito}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <span>Switch back to standard saved chat</span>
                </button>
              </div>
            )}
          </>
        ) : (
          <>
            <div className="mb-5 flex justify-center">
              <NexGPTLogo size={44} />
            </div>

            <h1
              className="break-words text-2xl font-semibold tracking-tight text-[var(--text-primary)] sm:text-[1.875rem]"
              style={{ textWrap: 'balance', overflowWrap: 'anywhere' }}
            >
              {greetingHeading}
            </h1>

            <p className="mt-2.5 text-[0.95rem] text-[var(--text-secondary)]">
              Ask anything. Explore ideas. Get things done.
            </p>
          </>
        )}

        <div
          className="mt-8 grid grid-cols-1 gap-2.5 text-left sm:grid-cols-2"
          role="list"
          aria-label="Suggested actions"
        >
          {SUGGESTION_CARDS.map((card) => (
            <button
              key={card.id}
              type="button"
              disabled={disabled}
              onClick={() => onSelectPrompt(card.promptText)}
              className="group flex min-h-[56px] items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-main)] px-4 py-3.5 text-left text-sm font-medium text-[var(--text-primary)] transition-colors duration-150 hover:border-[var(--border-strong)] hover:bg-[var(--bg-sidebar)] active:scale-[0.99] disabled:pointer-events-none disabled:opacity-50"
            >
              <span className="flex items-center gap-2.5 leading-snug">
                <span aria-hidden="true" className="text-base leading-none">
                  {card.icon}
                </span>
                <span>{card.label}</span>
              </span>
              <ArrowUpRight className="h-4 w-4 shrink-0 text-[var(--text-muted)] transition-transform duration-150 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-[var(--text-primary)]" />
            </button>
          ))}
        </div>
      </div>
    </div>
  );
});
