import React from 'react';
import { Keyboard, MapPin, ShieldCheck, X } from 'lucide-react';
import type { LocationPermissionPrompt } from '../types/chat';

interface LocationPermissionCardProps {
  prompt: LocationPermissionPrompt;
  onAllowLocation: (pendingQuery: string) => void;
  onEnterManually: () => void;
  onDismiss: () => void;
}

export const LocationPermissionCard: React.FC<LocationPermissionCardProps> = ({
  prompt,
  onAllowLocation,
  onEnterManually,
  onDismiss,
}) => {
  if (prompt.dismissed) return null;

  return (
    <div className="my-3 rounded-2xl border border-blue-200 bg-blue-50/70 p-4 dark:border-blue-900/60 dark:bg-blue-950/30">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-blue-600 text-white">
            <MapPin className="h-4.5 w-4.5" />
          </div>
          <div>
            <h4 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Location access requested
            </h4>
            <p className="mt-1 text-xs leading-relaxed text-zinc-700 dark:text-zinc-300">
              {prompt.reason}
            </p>
            <p className="mt-1.5 inline-flex items-center gap-1.5 text-[11px] text-zinc-500 dark:text-zinc-400">
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>Used only for this request. Never saved in browser storage or chat logs.</span>
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onDismiss}
          className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-200/70 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
          aria-label="Dismiss location request"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2 pl-12">
        <button
          type="button"
          onClick={() => onAllowLocation(prompt.pendingQuery)}
          className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-blue-700"
        >
          <MapPin className="h-3.5 w-3.5" />
          <span>{prompt.actionLabel || 'Allow Location Access'}</span>
        </button>

        <button
          type="button"
          onClick={onEnterManually}
          className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-3 py-2 text-xs font-medium text-zinc-700 transition hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
        >
          <Keyboard className="h-3.5 w-3.5" />
          <span>Enter Location Manually</span>
        </button>

        <button
          type="button"
          onClick={onDismiss}
          className="px-2.5 py-2 text-xs font-medium text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200"
        >
          Not Now
        </button>
      </div>
    </div>
  );
};
