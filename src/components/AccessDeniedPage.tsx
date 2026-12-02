import { ArrowLeft, Lock, ShieldAlert } from 'lucide-react';
import { NexGPTLogo } from './NexGPTLogo';

interface AccessDeniedPageProps {
  userEmail?: string;
  onReturnToChat: () => void;
}

export function AccessDeniedPage({
  userEmail,
  onReturnToChat,
}: AccessDeniedPageProps) {
  return (
    <div
      className="flex min-h-dvh w-full flex-col items-center justify-center bg-[var(--bg-main)] px-4 py-10 text-[var(--text-primary)]"
      role="alert"
      aria-labelledby="access-denied-heading"
    >
      <div className="w-full max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-6 sm:p-8 shadow-xl">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <NexGPTLogo size={26} />
            <span className="text-sm font-semibold tracking-tight text-[var(--text-primary)]">
              NexGPT AI
            </span>
          </div>
          <span className="inline-flex items-center gap-1 rounded-md border border-[var(--danger)]/35 bg-[var(--danger-soft)] px-2 py-0.5 font-mono text-[11px] font-semibold text-[var(--danger)]">
            403 FORBIDDEN
          </span>
        </div>

        <div className="mt-6 flex h-12 w-12 items-center justify-center rounded-xl border border-[var(--danger)]/35 bg-[var(--danger-soft)] text-[var(--danger)]">
          <ShieldAlert className="h-6 w-6" />
        </div>

        <h1
          id="access-denied-heading"
          className="mt-4 text-xl font-semibold tracking-tight text-[var(--text-primary)]"
        >
          Access Denied
        </h1>

        <p className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">
          You do not have administrator permissions to view the NexGPT AI Admin Console or modify system configuration.
        </p>

        <div className="mt-5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-3.5 text-xs space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[var(--text-secondary)]">Assigned Role</span>
            <span className="inline-flex items-center gap-1 font-mono font-semibold text-[var(--text-primary)]">
              <Lock className="h-3 w-3 text-[var(--text-secondary)]" />
              USER
            </span>
          </div>
          {userEmail && (
            <div className="flex items-center justify-between gap-2">
              <span className="text-[var(--text-secondary)]">Signed-in Account</span>
              <span className="truncate font-medium text-[var(--text-primary)]">
                {userEmail}
              </span>
            </div>
          )}
          <div className="border-t border-[var(--border-subtle)] pt-2 text-[11px] text-[var(--text-secondary)]">
            This unauthorized access attempt has been rejected by server-side authorization.
          </div>
        </div>

        <button
          type="button"
          onClick={onReturnToChat}
          className="mt-6 inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-[var(--accent)] px-4 text-sm font-semibold text-white transition-colors hover:bg-[var(--accent-hover)]"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Return to NexGPT AI</span>
        </button>
      </div>
    </div>
  );
}
