import React from 'react';
import { EyeOff, Menu, Moon, PanelLeftClose, PanelLeftOpen, SquarePen, Sun } from 'lucide-react';
import { useTheme } from '../context/ThemeProvider';
import { NexGPTLogo } from './NexGPTLogo';

interface ChatHeaderProps {
  title?: string;
  isSidebarCollapsed: boolean;
  isIncognitoMode?: boolean;
  onToggleDesktopSidebar: () => void;
  onOpenMobileSidebar: () => void;
  onNewChat: () => void;
  onToggleIncognito?: () => void;
}

export const ChatHeader = React.memo(function ChatHeader({
  title,
  isSidebarCollapsed,
  isIncognitoMode = false,
  onToggleDesktopSidebar,
  onOpenMobileSidebar,
  onNewChat,
  onToggleIncognito,
}: ChatHeaderProps) {
  const { resolvedTheme, setTheme } = useTheme();

  const handleToggleTheme = () => {
    setTheme(resolvedTheme === 'dark' ? 'light' : 'dark');
  };

  return (
    <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-main)]/95 px-3 backdrop-blur-sm sm:px-5">
      {/* LEFT + BRAND AREA */}
      <div className="flex min-w-0 items-center gap-2.5">
        {/* Mobile circular menu button */}
        <button
          type="button"
          onClick={onOpenMobileSidebar}
          aria-label="Open navigation menu"
          title="Menu"
          className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] md:hidden"
        >
          <Menu className="h-4.5 w-4.5" />
        </button>

        {/* Desktop circular menu / sidebar toggle button */}
        <button
          type="button"
          onClick={onToggleDesktopSidebar}
          aria-label={isSidebarCollapsed ? 'Open sidebar' : 'Collapse sidebar'}
          title={isSidebarCollapsed ? 'Open sidebar (Ctrl+B)' : 'Collapse sidebar (Ctrl+B)'}
          className="hidden h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] md:inline-flex"
        >
          {isSidebarCollapsed ? (
            <PanelLeftOpen className="h-4.5 w-4.5" />
          ) : (
            <PanelLeftClose className="h-4.5 w-4.5" />
          )}
        </button>

        {/* NexGPT Logo + Brand Name */}
        <button
          type="button"
          onClick={onNewChat}
          aria-label="NexGPT AI — New Chat"
          className="flex shrink-0 items-center gap-2 rounded-full py-1 pr-2 text-left transition-opacity hover:opacity-90"
        >
          <NexGPTLogo size={26} />
          <span className="whitespace-nowrap text-[0.98rem] font-semibold tracking-tight text-[var(--text-primary)]">
            NexGPT AI
          </span>
        </button>

        {/* Active conversation title breadcrumb (standard mode) */}
        {!isIncognitoMode && title && (
          <div className="hidden min-w-0 items-center gap-2 md:flex">
            <span aria-hidden="true" className="text-[var(--border-strong)]">
              /
            </span>
            <h2 className="max-w-[18rem] truncate text-xs font-medium text-[var(--text-secondary)] lg:max-w-[26rem]">
              {title}
            </h2>
          </div>
        )}
      </div>

      {/* RIGHT ACTION BUTTONS: Incognito Toggle, New Chat (Compose), Theme Toggle */}
      <div className="flex shrink-0 items-center gap-2">
        {onToggleIncognito && (
          <button
            type="button"
            onClick={onToggleIncognito}
            aria-label={isIncognitoMode ? 'Incognito mode enabled — exit Incognito Chat' : 'Start Incognito Chat'}
            aria-pressed={isIncognitoMode}
            title={
              isIncognitoMode
                ? 'Incognito mode active (click to exit)'
                : 'Incognito Chat (not saved to history)'
            }
            className={`relative inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border transition-colors ${
              isIncognitoMode
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] ring-2 ring-[var(--accent)]/20'
                : 'border-[var(--border-subtle)] bg-[var(--bg-sidebar)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
            }`}
          >
            <EyeOff className="h-4.5 w-4.5" />
            {isIncognitoMode && (
              <span
                aria-hidden="true"
                className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-[var(--accent)] ring-2 ring-[var(--bg-main)]"
              />
            )}
          </button>
        )}

        <button
          type="button"
          onClick={onNewChat}
          aria-label="Start new chat"
          title="New Chat (Ctrl+Shift+O)"
          className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <SquarePen className="h-4.5 w-4.5" />
        </button>

        <button
          type="button"
          onClick={handleToggleTheme}
          aria-label={resolvedTheme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
          title={resolvedTheme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
          className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          {resolvedTheme === 'dark' ? (
            <Sun className="h-4.5 w-4.5" />
          ) : (
            <Moon className="h-4.5 w-4.5" />
          )}
        </button>
      </div>
    </header>
  );
});
