import React from 'react';
import {
  AlertTriangle,
  ExternalLink,
  FileText,
  Film,
  Globe,
  PlaySquare,
  Share2,
} from 'lucide-react';
import type { LinkSourceItem, LinkSourceType } from '../types/chat';

interface LinkSourceCardsProps {
  sources: LinkSourceItem[];
}

function getSourceIcon(type: LinkSourceType) {
  switch (type) {
    case 'pdf':
      return FileText;
    case 'youtube':
      return PlaySquare;
    case 'video':
      return Film;
    case 'instagram':
    case 'facebook':
      return Share2;
    default:
      return Globe;
  }
}

function getTypeLabel(type: LinkSourceType): string {
  switch (type) {
    case 'pdf':
      return 'PDF Document';
    case 'youtube':
      return 'YouTube Video';
    case 'instagram':
      return 'Instagram';
    case 'facebook':
      return 'Facebook';
    case 'video':
      return 'Video Stream';
    default:
      return 'Webpage';
  }
}

export const LinkSourceCards: React.FC<LinkSourceCardsProps> = ({ sources }) => {
  if (!sources || sources.length === 0) return null;

  return (
    <div className="mb-3 grid gap-2 sm:grid-cols-2">
      {sources.map((src, idx) => {
        const Icon = getSourceIcon(src.type);
        const isRestrictedOrError = src.status === 'restricted' || src.status === 'error';

        return (
          <div
            key={`${src.canonicalUrl}_${idx}`}
            className={`rounded-xl border px-3.5 py-2.5 text-xs transition ${
              isRestrictedOrError
                ? 'border-amber-300/80 bg-amber-50/70 dark:border-amber-800/70 dark:bg-amber-950/30'
                : 'border-zinc-200 bg-zinc-50/80 dark:border-zinc-800 dark:bg-zinc-900/70'
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <div
                  className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${
                    isRestrictedOrError
                      ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                      : 'bg-blue-600/10 text-blue-600 dark:bg-blue-500/15 dark:text-blue-400'
                  }`}
                >
                  {isRestrictedOrError ? (
                    <AlertTriangle className="h-3.5 w-3.5" />
                  ) : (
                    <Icon className="h-3.5 w-3.5" />
                  )}
                </div>
                <div className="min-w-0">
                  <p className="truncate font-semibold text-zinc-900 dark:text-zinc-100">
                    {src.title}
                  </p>
                  <p className="truncate text-[11px] text-zinc-500 dark:text-zinc-400">
                    {getTypeLabel(src.type)} • {src.domain}
                  </p>
                </div>
              </div>

              <a
                href={src.canonicalUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="shrink-0 rounded-md p-1 text-zinc-400 hover:bg-zinc-200/70 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                title="Open source link"
              >
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            </div>

            <p className="mt-1.5 text-[11px] leading-relaxed text-zinc-600 dark:text-zinc-400">
              {src.summaryNote}
            </p>
            {src.suggestedAction && (
              <p className="mt-1 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                Tip: {src.suggestedAction}
              </p>
            )}
          </div>
        );
      })}
    </div>
  );
};
