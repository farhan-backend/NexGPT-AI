import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Info,
  MessageSquare,
  MoreHorizontal,
  MoreVertical,
  Pencil,
  Pin,
  PinOff,
  Search,
  Settings,
  ShieldCheck,
  SquarePen,
  Trash2,
  X,
} from 'lucide-react';
import {
  filterConversations,
  groupConversationsByDate,
} from '../services/conversationManager';
import type { ChatMessage, Conversation, SettingsTab, UserProfileRecord } from '../types/chat';
import { NexGPTLogo } from './NexGPTLogo';

interface SidebarProps {
  conversations: Conversation[];
  activeConversationId: string | null;
  isIncognitoMode?: boolean;
  messageCache?: Record<string, ChatMessage[]>;
  userProfile: UserProfileRecord | null;
  displayName: string;
  isAdmin: boolean;
  hasMoreConversations?: boolean;
  onLoadMoreConversations?: () => void;
  isDesktopCollapsed: boolean;
  isMobileOpen: boolean;
  onToggleDesktopCollapse: () => void;
  onCloseMobile: () => void;
  onNewChat: () => void;
  onStartIncognitoChat?: () => void;
  onSelectConversation: (id: string) => void;
  onTogglePinConversation?: (id: string, nextPinned: boolean) => void;
  onRenameConversation: (id: string, newTitle: string) => void;
  onDeleteConversation: (id: string) => void;
  onOpenSettings: (tab: SettingsTab) => void;
  onOpenAdmin: () => void;
  onSignOut?: () => void;
}

export const Sidebar = React.memo(function Sidebar({
  conversations,
  activeConversationId,
  isIncognitoMode = false,
  messageCache,
  userProfile,
  displayName,
  isAdmin,
  hasMoreConversations = false,
  onLoadMoreConversations,
  isDesktopCollapsed,
  isMobileOpen,
  onToggleDesktopCollapse,
  onCloseMobile,
  onNewChat,
  onSelectConversation,
  onTogglePinConversation,
  onRenameConversation,
  onDeleteConversation,
  onOpenSettings,
  onOpenAdmin,
}: SidebarProps) {
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [isHeaderMenuOpen, setIsHeaderMenuOpen] = useState(false);
  const [openMenuConvId, setOpenMenuConvId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [avatarError, setAvatarError] = useState(false);
  const [swipeOffsetX, setSwipeOffsetX] = useState(0);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const headerMenuRef = useRef<HTMLDivElement | null>(null);
  const contextMenuContainerRef = useRef<HTMLDivElement | null>(null);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressTriggeredRef = useRef<boolean>(false);

  // Mobile drawer swipe-left gesture tracking
  const swipeStartXRef = useRef<number | null>(null);
  const swipeStartYRef = useRef<number | null>(null);
  const isSwipingDrawerRef = useRef<boolean>(false);

  const grouped = useMemo(() => {
    const filtered = filterConversations(conversations, searchQuery, messageCache);
    return groupConversationsByDate(filtered);
  }, [conversations, searchQuery, messageCache]);

  useEffect(() => {
    if (isSearchOpen) {
      setTimeout(() => {
        searchInputRef.current?.focus();
      }, 30);
    }
  }, [isSearchOpen]);

  useEffect(() => {
    if (editingId) {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    }
  }, [editingId]);

  useEffect(() => {
    if (!isMobileOpen) {
      setSwipeOffsetX(0);
      setIsHeaderMenuOpen(false);
    }
  }, [isMobileOpen]);

  useEffect(() => {
    const handleOutsideClick = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        isHeaderMenuOpen &&
        headerMenuRef.current &&
        !headerMenuRef.current.contains(target)
      ) {
        setIsHeaderMenuOpen(false);
      }
      if (
        openMenuConvId &&
        contextMenuContainerRef.current &&
        !contextMenuContainerRef.current.contains(target)
      ) {
        setOpenMenuConvId(null);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (isHeaderMenuOpen) {
          setIsHeaderMenuOpen(false);
        } else if (openMenuConvId) {
          setOpenMenuConvId(null);
        } else if (isSearchOpen) {
          setIsSearchOpen(false);
          setSearchQuery('');
        } else if (isMobileOpen) {
          onCloseMobile();
        } else if (!isDesktopCollapsed) {
          onToggleDesktopCollapse();
        }
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    window.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      window.removeEventListener('keydown', handleKey);
    };
  }, [
    isHeaderMenuOpen,
    openMenuConvId,
    isSearchOpen,
    isMobileOpen,
    isDesktopCollapsed,
    onCloseMobile,
    onToggleDesktopCollapse,
  ]);

  const clearLongPressTimer = () => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  const handleTouchStartItem = (convId: string) => {
    clearLongPressTimer();
    longPressTriggeredRef.current = false;
    longPressTimerRef.current = setTimeout(() => {
      longPressTriggeredRef.current = true;
      setConfirmDeleteId(null);
      setEditingId(null);
      setOpenMenuConvId(convId);
    }, 520);
  };

  const handleTouchEndItem = () => {
    clearLongPressTimer();
  };

  const handleDrawerTouchStart = (e: React.TouchEvent<HTMLElement>) => {
    if (e.touches.length !== 1) return;
    swipeStartXRef.current = e.touches[0].clientX;
    swipeStartYRef.current = e.touches[0].clientY;
    isSwipingDrawerRef.current = false;
  };

  const handleDrawerTouchMove = (e: React.TouchEvent<HTMLElement>) => {
    if (swipeStartXRef.current === null || swipeStartYRef.current === null) return;
    const dx = e.touches[0].clientX - swipeStartXRef.current;
    const dy = e.touches[0].clientY - swipeStartYRef.current;

    if (!isSwipingDrawerRef.current) {
      // Begin horizontal swipe-left tracking only if horizontal motion clearly dominates vertical scrolling
      if (dx < -14 && Math.abs(dx) > Math.abs(dy) * 1.4) {
        isSwipingDrawerRef.current = true;
        clearLongPressTimer();
      } else if (Math.abs(dy) > 14) {
        swipeStartXRef.current = null;
        swipeStartYRef.current = null;
        return;
      }
    }

    if (isSwipingDrawerRef.current) {
      setSwipeOffsetX(Math.min(0, Math.max(-280, dx)));
    }
  };

  const handleDrawerTouchEnd = () => {
    if (isSwipingDrawerRef.current && swipeOffsetX < -64) {
      setSwipeOffsetX(0);
      swipeStartXRef.current = null;
      swipeStartYRef.current = null;
      isSwipingDrawerRef.current = false;
      onCloseMobile();
      return;
    }
    setSwipeOffsetX(0);
    swipeStartXRef.current = null;
    swipeStartYRef.current = null;
    isSwipingDrawerRef.current = false;
  };

  const startRename = (conv: Conversation, e?: React.MouseEvent) => {
    e?.stopPropagation();
    setOpenMenuConvId(null);
    setConfirmDeleteId(null);
    setEditingId(conv.id);
    setEditValue(conv.title);
  };

  const commitRename = () => {
    if (editingId) {
      const trimmed = editValue.trim();
      if (trimmed) {
        onRenameConversation(editingId, trimmed);
      }
    }
    setEditingId(null);
    setEditValue('');
  };

  const cancelRename = () => {
    setEditingId(null);
    setEditValue('');
  };

  const toggleSearch = () => {
    setIsHeaderMenuOpen(false);
    setIsSearchOpen((prev) => {
      const next = !prev;
      if (!next) {
        setSearchQuery('');
      }
      return next;
    });
  };

  const effectiveName = userProfile?.displayName || displayName || 'User';
  const userInitial = (effectiveName.trim()[0] || 'U').toUpperCase();
  const secondaryLabel =
    userProfile?.email || userProfile?.phoneNumber || 'Synced account';

  const renderContent = (isMobileDrawer: boolean) => (
    <div
      className="flex h-full flex-col bg-[var(--bg-sidebar)] text-[var(--text-primary)]"
      onClick={(e) => e.stopPropagation()}
    >
      {/* TOP HEADER: NexGPT AI logo/name on left + Circular Search Icon & Vertical Three-Dot Menu on right */}
      <div className="flex h-14 shrink-0 items-center justify-between gap-2 px-3.5">
        <button
          type="button"
          onClick={() => {
            setIsHeaderMenuOpen(false);
            onNewChat();
            if (isMobileDrawer) onCloseMobile();
          }}
          className="flex min-w-0 items-center gap-2.5 rounded-full py-1 pr-2 text-left transition-opacity hover:opacity-85"
          aria-label="NexGPT AI — Start new chat"
        >
          <NexGPTLogo size={25} />
          <span className="truncate whitespace-nowrap text-[0.96rem] font-semibold tracking-tight text-[var(--text-primary)]">
            NexGPT AI
          </span>
        </button>

        {/* Right Controls: Circular Search Icon + Vertical Three-Dot Menu */}
        <div className="flex shrink-0 items-center gap-1.5">
          {/* Circular Search Icon Button */}
          <button
            type="button"
            onClick={toggleSearch}
            aria-label={isSearchOpen ? 'Close conversation search' : 'Search conversations'}
            aria-expanded={isSearchOpen}
            title={isSearchOpen ? 'Close search (Esc)' : 'Search conversations'}
            className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border transition-colors ${
              isSearchOpen || searchQuery.trim()
                ? 'border-[#2563eb] bg-[#2563eb]/12 text-[#2563eb]'
                : 'border-[var(--border-subtle)] bg-[var(--bg-main)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Search className="h-4 w-4" />
          </button>

          {/* Circular Vertical Three-Dot Menu Trigger & Role-Based Popover */}
          <div ref={headerMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setIsHeaderMenuOpen((prev) => !prev)}
              aria-label="More options"
              aria-expanded={isHeaderMenuOpen}
              aria-haspopup="menu"
              title="More options"
              className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border transition-colors ${
                isHeaderMenuOpen
                  ? 'border-[#2563eb] bg-[#2563eb]/12 text-[#2563eb]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-main)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
              }`}
            >
              <MoreVertical className="h-4 w-4" />
            </button>

            {isHeaderMenuOpen && (
              <div
                role="menu"
                aria-label="Sidebar menu"
                className="nexgpt-popover-in absolute right-0 top-11 z-40 w-48 overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-1.5 shadow-xl"
              >
                {isAdmin && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setIsHeaderMenuOpen(false);
                      onOpenAdmin();
                      if (isMobileDrawer) onCloseMobile();
                    }}
                    className="flex min-h-[40px] w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[0.83rem] font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)]"
                  >
                    <ShieldCheck className="h-4 w-4 shrink-0" />
                    <span className="truncate">Admin Console</span>
                  </button>
                )}

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setIsHeaderMenuOpen(false);
                    onOpenSettings('general');
                    if (isMobileDrawer) onCloseMobile();
                  }}
                  className="flex min-h-[40px] w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[0.83rem] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                >
                  <Settings className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
                  <span className="truncate">Settings</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setIsHeaderMenuOpen(false);
                    onOpenSettings('about');
                    if (isMobileDrawer) onCloseMobile();
                  }}
                  className="flex min-h-[40px] w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[0.83rem] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                >
                  <Info className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
                  <span className="truncate">About NexGPT AI</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Expandable Conversation Search Drawer when Search Icon is tapped */}
      {isSearchOpen && (
        <div className="shrink-0 px-3 pb-2.5">
          <div className="relative flex items-center">
            <Search
              className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-[var(--text-secondary)]"
              aria-hidden="true"
            />
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.stopPropagation();
                  setIsSearchOpen(false);
                  setSearchQuery('');
                }
              }}
              placeholder="Search chats..."
              aria-label="Search conversations"
              className="h-9 w-full rounded-full border border-[var(--border-subtle)] bg-[var(--bg-main)] pl-8 pr-8 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] transition-colors focus:border-[#2563eb] focus:outline-none"
            />
            <button
              type="button"
              onClick={() => {
                if (searchQuery) {
                  setSearchQuery('');
                  searchInputRef.current?.focus();
                } else {
                  setIsSearchOpen(false);
                }
              }}
              aria-label={searchQuery ? 'Clear search query' : 'Close search'}
              className="absolute right-2 inline-flex h-5 w-5 items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* MIDDLE: Pinned conversations + Grouped conversation history (Today, Yesterday, Previous 7 Days, Older) */}
      <nav
        aria-label="Conversation history"
        className="flex-1 overflow-y-auto px-2.5 pt-1 pb-3"
      >
        {grouped.length === 0 ? (
          <div className="px-2.5 py-8 text-center">
            <p className="text-xs text-[var(--text-secondary)]">
              {searchQuery.trim()
                ? 'No matching conversations found.'
                : 'Your conversations will appear here.'}
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {grouped.map((group) => (
              <div key={group.label}>
                <h3 className="flex items-center gap-1.5 px-2.5 pb-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)] select-none">
                  {group.label === 'Pinned' && (
                    <Pin className="h-3 w-3 text-[#2563eb]" />
                  )}
                  <span>{group.label}</span>
                </h3>
                <ul className="space-y-0.5">
                  {group.items.map((conv) => {
                    const isActive = !isIncognitoMode && conv.id === activeConversationId;
                    const isEditing = editingId === conv.id;
                    const isConfirmingDelete = confirmDeleteId === conv.id;
                    const isMenuOpen = openMenuConvId === conv.id;

                    return (
                      <li key={conv.id} className="group relative">
                        {isEditing ? (
                          <div className="flex items-center gap-1 rounded-xl bg-[var(--bg-main)] px-2.5 py-1.5 ring-1 ring-[#2563eb]">
                            <input
                              ref={renameInputRef}
                              type="text"
                              value={editValue}
                              onChange={(e) => setEditValue(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  commitRename();
                                } else if (e.key === 'Escape') {
                                  e.preventDefault();
                                  cancelRename();
                                }
                              }}
                              onBlur={commitRename}
                              aria-label="Rename conversation"
                              className="min-w-0 flex-1 bg-transparent text-xs text-[var(--text-primary)] focus:outline-none"
                            />
                            <button
                              type="button"
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={commitRename}
                              aria-label="Save title"
                              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[#2563eb] hover:bg-[var(--bg-hover)]"
                            >
                              <Check className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ) : isConfirmingDelete ? (
                          <div className="flex items-center justify-between gap-2 rounded-xl bg-[var(--danger-soft)] px-2.5 py-2 text-xs">
                            <span className="truncate font-medium text-[var(--danger)]">
                              Delete chat?
                            </span>
                            <div className="flex shrink-0 items-center gap-1">
                              <button
                                type="button"
                                onClick={() => {
                                  onDeleteConversation(conv.id);
                                  setConfirmDeleteId(null);
                                }}
                                aria-label="Confirm delete conversation"
                                className="rounded-lg bg-[var(--danger)] px-2 py-1 text-[11px] font-medium text-white hover:opacity-90"
                              >
                                Delete
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(null)}
                                aria-label="Cancel delete"
                                className="rounded-lg px-1.5 py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div
                            onContextMenu={(e) => {
                              e.preventDefault();
                              setConfirmDeleteId(null);
                              setEditingId(null);
                              setOpenMenuConvId((prev) =>
                                prev === conv.id ? null : conv.id
                              );
                            }}
                            onTouchStart={() => handleTouchStartItem(conv.id)}
                            onTouchEnd={handleTouchEndItem}
                            onTouchMove={handleTouchEndItem}
                            className={`flex items-center rounded-xl transition-colors duration-150 ${
                              isActive
                                ? 'bg-[var(--bg-active)] font-medium text-[var(--text-primary)]'
                                : 'text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => {
                                if (longPressTriggeredRef.current) {
                                  longPressTriggeredRef.current = false;
                                  return;
                                }
                                setConfirmDeleteId(null);
                                setOpenMenuConvId(null);
                                onSelectConversation(conv.id);
                                if (isMobileDrawer) onCloseMobile();
                              }}
                              className="flex min-h-[40px] min-w-0 flex-1 items-center gap-2.5 px-2.5 py-2 text-left text-[0.84rem]"
                            >
                              {conv.isPinned ? (
                                <Pin className="h-3.5 w-3.5 shrink-0 text-[#2563eb]" />
                              ) : (
                                <MessageSquare className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
                              )}
                              <span className="truncate">{conv.title}</span>
                            </button>

                            {/* Three-Dot Context Menu Trigger for Conversation Actions */}
                            <div
                              ref={isMenuOpen ? contextMenuContainerRef : undefined}
                              className={`relative flex items-center pr-1.5 transition-opacity duration-150 ${
                                isActive || isMenuOpen
                                  ? 'opacity-100'
                                  : 'opacity-100 md:opacity-0 md:group-hover:opacity-100 focus-within:opacity-100'
                              }`}
                            >
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setConfirmDeleteId(null);
                                  setEditingId(null);
                                  setOpenMenuConvId((prev) =>
                                    prev === conv.id ? null : conv.id
                                  );
                                }}
                                aria-label={`Options for ${conv.title}`}
                                aria-expanded={isMenuOpen}
                                aria-haspopup="menu"
                                title="Conversation options"
                                className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-main)] hover:text-[var(--text-primary)]"
                              >
                                <MoreHorizontal className="h-4 w-4" />
                              </button>

                              {/* Context Menu Dropdown: Pin / Unpin, Rename, Delete */}
                              {isMenuOpen && (
                                <div
                                  role="menu"
                                  aria-label={`Actions for ${conv.title}`}
                                  onClick={(e) => e.stopPropagation()}
                                  className="nexgpt-popover-in absolute right-1 top-8 z-30 w-40 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-1 shadow-xl"
                                >
                                  {onTogglePinConversation && (
                                    <button
                                      type="button"
                                      role="menuitem"
                                      onClick={() => {
                                        onTogglePinConversation(
                                          conv.id,
                                          !conv.isPinned
                                        );
                                        setOpenMenuConvId(null);
                                      }}
                                      className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                                    >
                                      {conv.isPinned ? (
                                        <>
                                          <PinOff className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
                                          <span>Unpin Chat</span>
                                        </>
                                      ) : (
                                        <>
                                          <Pin className="h-3.5 w-3.5 shrink-0 text-[#2563eb]" />
                                          <span>Pin Chat</span>
                                        </>
                                      )}
                                    </button>
                                  )}

                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={(e) => startRename(conv, e)}
                                    className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                                  >
                                    <Pencil className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
                                    <span>Rename</span>
                                  </button>

                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => {
                                      setOpenMenuConvId(null);
                                      setEditingId(null);
                                      setConfirmDeleteId(conv.id);
                                    }}
                                    className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-[var(--danger)] transition-colors hover:bg-[var(--danger-soft)]"
                                  >
                                    <Trash2 className="h-3.5 w-3.5 shrink-0" />
                                    <span>Delete</span>
                                  </button>
                                </div>
                              )}
                            </div>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}

            {hasMoreConversations && onLoadMoreConversations && !searchQuery && (
              <div className="pt-2">
                <button
                  type="button"
                  onClick={onLoadMoreConversations}
                  className="w-full rounded-xl border border-[var(--border-subtle)] py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  Load older conversations
                </button>
              </div>
            )}
          </div>
        )}
      </nav>

      {/* BOTTOM FIXED ACTION BAR: [ Blue Chat ] on Bottom-Left | [ User Profile / Avatar ] on Bottom-Right */}
      <div className="shrink-0 border-t border-[var(--border-subtle)] px-3.5 py-3">
        <div className="flex items-center justify-between gap-2">
          {/* Bottom-Left: ChatGPT-Inspired Blue Pill "Chat" Button */}
          <button
            type="button"
            onClick={() => {
              onNewChat();
              if (isMobileDrawer) onCloseMobile();
            }}
            aria-label="Start new chat"
            title="New Chat (Ctrl+Shift+O)"
            className="inline-flex h-10 items-center gap-2 rounded-full bg-[#2563eb] px-4 text-sm font-semibold text-white shadow-xs transition-all duration-150 hover:bg-[#1d4ed8] active:scale-[0.98]"
          >
            <SquarePen className="h-4 w-4 shrink-0 text-white" />
            <span>Chat</span>
          </button>

          {/* Bottom-Right: User Profile / Avatar Button (opens Account settings with Sign out) */}
          <button
            type="button"
            onClick={() => {
              onOpenSettings('account');
              if (isMobileDrawer) onCloseMobile();
            }}
            aria-label={`Account settings for ${effectiveName} (${secondaryLabel})`}
            title={`${effectiveName} (${secondaryLabel})`}
            className="group/avatar relative inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-main)] p-0.5 shadow-2xs transition-all duration-150 hover:border-[#2563eb] hover:ring-2 hover:ring-[#2563eb]/20 active:scale-[0.97]"
          >
            {userProfile?.photoURL && !avatarError ? (
              <img
                src={userProfile.photoURL}
                alt={effectiveName}
                referrerPolicy="no-referrer"
                onError={() => setAvatarError(true)}
                className="h-full w-full rounded-full object-cover"
              />
            ) : (
              <span className="flex h-full w-full items-center justify-center rounded-full bg-[#2563eb]/15 text-xs font-bold text-[#2563eb]">
                {userInitial}
              </span>
            )}
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop collapsible sidebar */}
      <aside
        aria-label="Sidebar navigation"
        className={`hidden h-full shrink-0 border-r border-[var(--border-subtle)] transition-[width] duration-200 ease-out md:block ${
          isDesktopCollapsed ? 'w-0 overflow-hidden border-r-0' : 'w-[268px]'
        }`}
      >
        {!isDesktopCollapsed && renderContent(false)}
      </aside>

      {/* Mobile slide-out drawer with outside-tap backdrop closing + swipe-left gesture */}
      {isMobileOpen && (
        <div
          className="fixed inset-0 z-40 flex md:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Navigation drawer"
        >
          <div
            className="fixed inset-0 bg-black/45 backdrop-blur-[1px] transition-opacity duration-200"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside
            onTouchStart={handleDrawerTouchStart}
            onTouchMove={handleDrawerTouchMove}
            onTouchEnd={handleDrawerTouchEnd}
            style={
              swipeOffsetX !== 0
                ? { transform: `translateX(${swipeOffsetX}px)`, transition: 'none' }
                : undefined
            }
            className="relative z-10 h-full w-[284px] max-w-[85vw] border-r border-[var(--border-subtle)] shadow-xl transition-transform duration-200 ease-out"
          >
            {renderContent(true)}
          </aside>
        </div>
      )}
    </>
  );
});
