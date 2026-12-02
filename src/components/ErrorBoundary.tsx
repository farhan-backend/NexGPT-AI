import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { NexGPTLogo } from './NexGPTLogo';

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = {
      hasError: false,
      errorMessage: '',
    };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    const raw = error instanceof Error ? error.message : String(error ?? 'Unexpected error');
    let friendly = 'An unexpected application error occurred. Please reload the page.';
    try {
      const parsed = JSON.parse(raw) as { error?: string; operationType?: string; path?: string };
      if (parsed && typeof parsed.error === 'string') {
        if (parsed.error.toLowerCase().includes('quota exceeded')) {
          friendly =
            'Firestore daily free-tier quota has been reached. Quota resets automatically the next day.';
        } else {
          friendly = `Database operation (${parsed.operationType || 'access'}) could not be completed: ${parsed.error}`;
        }
      }
    } catch {
      if (raw.toLowerCase().includes('quota exceeded')) {
        friendly =
          'Firestore daily free-tier quota has been reached. Quota resets automatically the next day.';
      }
    }
    return {
      hasError: true,
      errorMessage: friendly,
    };
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="flex min-h-dvh w-full flex-col items-center justify-center bg-[var(--bg-main)] px-4 text-[var(--text-primary)]">
        <div className="w-full max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-6 text-center">
          <div className="mb-4 flex justify-center">
            <NexGPTLogo size={36} />
          </div>
          <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-[var(--danger-soft)] text-[var(--danger)]">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <h1 className="text-lg font-semibold">Something went wrong</h1>
          <p className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">
            {this.state.errorMessage}
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-5 inline-flex h-10 items-center justify-center gap-2 rounded-xl bg-[var(--accent)] px-4 text-sm font-medium text-white transition-colors hover:bg-[var(--accent-hover)]"
          >
            <RefreshCw className="h-4 w-4" />
            <span>Reload NexGPT AI</span>
          </button>
        </div>
      </div>
    );
  }
}
