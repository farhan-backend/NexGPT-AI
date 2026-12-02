import { useEffect, useMemo, useState } from 'react';
import {
  Brain,
  Check,
  CheckCircle2,
  Download,
  Globe,
  Info,
  Loader2,
  LogOut,
  Mail,
  Monitor,
  Moon,
  Palette,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Search,
  Shield,
  Sliders,
  Square,
  Sun,
  Trash2,
  UserCheck,
  UserX,
  Volume2,
  X,
} from 'lucide-react';
import { useTheme } from '../context/ThemeProvider';
import {
  DEFAULT_MODEL_VOICE_MAP,
  MULTILINGUAL_SAMPLE_PHRASES,
  NEXGPT_MODEL_PROFILES,
  NEXGPT_VOICE_LIST,
  NEXGPT_VOICE_PROFILES,
  isValidTTSVoiceId,
  ttsController,
  useTTSState,
} from '../services/ttsService';
import type { PreviewSampleLanguageCode } from '../services/ttsService';
import type {
  MemoryCategory,
  SettingsTab,
  TTSVoiceId,
  ThemePreference,
  UserMemory,
  UserProfileRecord,
  UserSettings,
} from '../types/chat';
import { VALID_MEMORY_CATEGORIES } from '../types/chat';
import { NexGPTLogo } from './NexGPTLogo';

interface SettingsPanelProps {
  isOpen: boolean;
  initialTab: SettingsTab;
  userProfile: UserProfileRecord | null;
  emailVerified: boolean;
  settings: UserSettings;
  conversationCount: number;
  memories: UserMemory[];
  memoryEnabled: boolean;
  onClose: () => void;
  onUpdateSettings: (next: Partial<UserSettings>) => Promise<void> | void;
  onUpdateThemePreference: (theme: ThemePreference) => Promise<void> | void;
  onSendEmailVerification: () => Promise<void>;
  onRefreshEmailVerification: () => Promise<void>;
  onExportConversations: () => Promise<void> | void;
  onClearAllConversations: () => Promise<void> | void;
  onToggleMemoryEnabled: (enabled: boolean) => Promise<void>;
  onAddMemory: (payload: { category: MemoryCategory; memoryContent: string }) => Promise<void>;
  onUpdateMemory: (
    memoryId: string,
    patch: { category: MemoryCategory; memoryContent: string }
  ) => Promise<void>;
  onDeleteMemory: (memoryId: string) => Promise<void>;
  onClearAllMemories: () => Promise<void>;
  onDeleteAccount: () => Promise<void>;
  onSignOut: () => Promise<void>;
}

const TABS: Array<{ id: SettingsTab; label: string; icon: typeof Sliders }> = [
  { id: 'account', label: 'Account', icon: UserCheck },
  { id: 'memory', label: 'Memory', icon: Brain },
  { id: 'voice', label: 'Voice & Speech', icon: Volume2 },
  { id: 'general', label: 'General', icon: Sliders },
  { id: 'appearance', label: 'Appearance', icon: Palette },
  { id: 'about', label: 'About', icon: Info },
  { id: 'privacy', label: 'Privacy & Terms', icon: Shield },
];

const THEME_OPTIONS: Array<{ value: ThemePreference; label: string; icon: typeof Sun }> = [
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
  { value: 'system', label: 'System', icon: Monitor },
];

function formatProviderName(provider?: string): string {
  switch (provider) {
    case 'google.com':
      return 'Google Account';
    case 'phone':
      return 'Mobile Phone (OTP)';
    case 'password':
      return 'Email & Password';
    default:
      return 'Authenticated Account';
  }
}

export function SettingsPanel({
  isOpen,
  initialTab,
  userProfile,
  emailVerified,
  settings,
  conversationCount,
  memories,
  memoryEnabled,
  onClose,
  onUpdateSettings,
  onUpdateThemePreference,
  onSendEmailVerification,
  onRefreshEmailVerification,
  onExportConversations,
  onClearAllConversations,
  onToggleMemoryEnabled,
  onAddMemory,
  onUpdateMemory,
  onDeleteMemory,
  onClearAllMemories,
  onDeleteAccount,
  onSignOut,
}: SettingsPanelProps) {
  const { theme, setTheme } = useTheme();
  const { globalState: ttsGlobalState } = useTTSState();
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  const [confirmClear, setConfirmClear] = useState(false);
  const [confirmClearMemories, setConfirmClearMemories] = useState(false);
  const [confirmDeleteAccount, setConfirmDeleteAccount] = useState(false);
  const [nameInput, setNameInput] = useState(settings.displayName);
  const [isBusy, setIsBusy] = useState(false);
  const [feedbackMsg, setFeedbackMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [avatarLoadError, setAvatarLoadError] = useState(false);

  // Memory tab local controls
  const [memorySearch, setMemorySearch] = useState('');
  const [memoryCategoryFilter, setMemoryCategoryFilter] = useState<'All' | MemoryCategory>('All');
  const [newMemoryCategory, setNewMemoryCategory] = useState<MemoryCategory>('Personal');
  const [newMemoryText, setNewMemoryText] = useState('');
  const [showAddMemoryForm, setShowAddMemoryForm] = useState(false);
  const [editingMemoryId, setEditingMemoryId] = useState<string | null>(null);
  const [editingMemoryCategory, setEditingMemoryCategory] = useState<MemoryCategory>('Personal');
  const [editingMemoryText, setEditingMemoryText] = useState('');
  const [busyMemoryId, setBusyMemoryId] = useState<string | null>(null);

  const filteredMemories = useMemo(() => {
    const q = memorySearch.trim().toLowerCase();
    return memories.filter((m) => {
      if (m.status !== 'active') return false;
      if (memoryCategoryFilter !== 'All' && m.category !== memoryCategoryFilter) {
        return false;
      }
      if (!q) return true;
      return (
        m.memoryContent.toLowerCase().includes(q) ||
        m.category.toLowerCase().includes(q) ||
        m.memoryKey.toLowerCase().includes(q)
      );
    });
  }, [memories, memorySearch, memoryCategoryFilter]);

  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab);
      setConfirmClear(false);
      setConfirmClearMemories(false);
      setConfirmDeleteAccount(false);
      setNameInput(userProfile?.displayName || settings.displayName);
      setFeedbackMsg(null);
      setErrorMsg(null);
      setAvatarLoadError(false);
      setEditingMemoryId(null);
      setShowAddMemoryForm(false);
    }
  }, [isOpen, initialTab, userProfile?.displayName, settings.displayName]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleSaveName = async () => {
    const trimmed = nameInput.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!trimmed) {
      setErrorMsg('Display name cannot be empty.');
      setFeedbackMsg(null);
      return;
    }
    setIsBusy(true);
    setErrorMsg(null);
    setFeedbackMsg(null);
    try {
      const nextName = trimmed.slice(0, 80);
      await onUpdateSettings({ displayName: nextName });
      setNameInput(nextName);
      setFeedbackMsg('Display name updated.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not update display name.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleThemeSelect = async (nextTheme: ThemePreference) => {
    setTheme(nextTheme);
    try {
      await onUpdateThemePreference(nextTheme);
    } catch {
      // Local theme still applied
    }
  };

  const handleTriggerVerifyEmail = async () => {
    setIsBusy(true);
    setErrorMsg(null);
    setFeedbackMsg(null);
    try {
      await onSendEmailVerification();
      setFeedbackMsg('Verification email sent. Please check your inbox.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not send verification email.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleRefreshVerifyStatus = async () => {
    setIsBusy(true);
    setErrorMsg(null);
    setFeedbackMsg(null);
    try {
      await onRefreshEmailVerification();
      setFeedbackMsg('Verification status refreshed.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not refresh status.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleConfirmDeleteAccount = async () => {
    setIsBusy(true);
    setErrorMsg(null);
    try {
      await onDeleteAccount();
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Could not delete account. For security, please sign out, sign in again, and retry.'
      );
      setIsBusy(false);
    }
  };

  const userInitial = ((userProfile?.displayName || settings.displayName || 'U').trim()[0] || 'U').toUpperCase();
  const createdDateStr = userProfile?.createdAt
    ? new Date(userProfile.createdAt).toLocaleDateString(undefined, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      })
    : 'Today';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
    >
      <div
        className="fixed inset-0 bg-black/50"
        onClick={onClose}
        aria-hidden="true"
      />

      <div className="relative z-10 flex max-h-[88dvh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-main)] shadow-2xl">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-5 py-4">
          <h2
            id="settings-modal-title"
            className="text-base font-semibold text-[var(--text-primary)]"
          >
            {activeTab === 'account'
              ? 'Account & Profile'
              : activeTab === 'memory'
              ? 'Personal Memory'
              : 'Settings'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4.5 w-4.5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
          {/* Navigation */}
          <nav
            aria-label="Settings sections"
            className="flex shrink-0 gap-1 overflow-x-auto border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-2 sm:w-48 sm:flex-col sm:border-b-0 sm:border-r sm:p-3"
          >
            {TABS.map((tab) => {
              const Icon = tab.icon;
              const isSelected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setActiveTab(tab.id);
                    setConfirmClear(false);
                    setConfirmClearMemories(false);
                    setConfirmDeleteAccount(false);
                    setEditingMemoryId(null);
                    setFeedbackMsg(null);
                    setErrorMsg(null);
                  }}
                  className={`flex items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 sm:w-full sm:text-[0.84rem] ${
                    isSelected
                      ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </nav>

          {/* Content */}
          <div className="flex-1 overflow-y-auto p-5">
            {feedbackMsg && (
              <div className="mb-4 flex items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--accent-soft)] px-3.5 py-2.5 text-xs text-[var(--text-primary)]">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                <span>{feedbackMsg}</span>
              </div>
            )}

            {errorMsg && (
              <div className="mb-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--danger-soft)] px-3.5 py-2.5 text-xs text-[var(--text-primary)]">
                {errorMsg}
              </div>
            )}

            {/* ACCOUNT TAB */}
            {activeTab === 'account' && (
              <div className="space-y-6">
                {/* Profile Summary Header */}
                <div className="flex items-center gap-3.5">
                  {userProfile?.photoURL && !avatarLoadError ? (
                    <img
                      src={userProfile.photoURL}
                      alt={userProfile.displayName}
                      referrerPolicy="no-referrer"
                      onError={() => setAvatarLoadError(true)}
                      className="h-14 w-14 shrink-0 rounded-full border border-[var(--border-subtle)] object-cover"
                    />
                  ) : (
                    <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-lg font-semibold text-[var(--accent)]">
                      {userInitial}
                    </div>
                  )}

                  <div className="min-w-0 flex-1">
                    <h3 className="truncate text-base font-semibold text-[var(--text-primary)]">
                      {userProfile?.displayName || settings.displayName}
                    </h3>
                    <p className="truncate text-xs text-[var(--text-secondary)]">
                      {userProfile?.email || userProfile?.phoneNumber || 'Authenticated user'}
                    </p>
                    <p className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                      {formatProviderName(userProfile?.authProvider)} · Joined {createdDateStr}
                    </p>
                  </div>
                </div>

                {/* Edit Display Name */}
                <div>
                  <label
                    htmlFor="account-display-name"
                    className="block text-sm font-medium text-[var(--text-primary)]"
                  >
                    Full name / Display name
                  </label>
                  <div className="mt-2 flex items-center gap-2">
                    <input
                      id="account-display-name"
                      type="text"
                      maxLength={80}
                      value={nameInput}
                      onChange={(e) => setNameInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void handleSaveName();
                        }
                      }}
                      className="h-9 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 text-sm text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleSaveName()}
                      className="h-9 rounded-lg bg-[var(--accent)] px-3.5 text-xs font-medium text-white transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-50 whitespace-nowrap shrink-0"
                    >
                      Save
                    </button>
                  </div>
                </div>

                {/* Account Details Grid */}
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-3.5 space-y-2.5 text-xs">
                  {userProfile?.email && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[var(--text-secondary)]">Email address</span>
                      <span className="font-medium text-[var(--text-primary)] truncate">
                        {userProfile.email} (
                        {emailVerified ? 'Verified' : 'Unverified'})
                      </span>
                    </div>
                  )}

                  {userProfile?.phoneNumber && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[var(--text-secondary)]">Verified phone</span>
                      <span className="font-medium text-[var(--text-primary)] tabular-nums">
                        {userProfile.phoneNumber}
                      </span>
                    </div>
                  )}

                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[var(--text-secondary)]">Authentication method</span>
                    <span className="font-medium text-[var(--text-primary)]">
                      {formatProviderName(userProfile?.authProvider)}
                    </span>
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[var(--text-secondary)]">Account created</span>
                    <span className="font-medium text-[var(--text-primary)] tabular-nums">
                      {createdDateStr}
                    </span>
                  </div>
                </div>

                {/* Email verification actions if unverified email/password user */}
                {userProfile?.email && !emailVerified && (
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-3.5 space-y-2.5">
                    <div className="flex items-start gap-2">
                      <Mail className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent)]" />
                      <div>
                        <p className="text-xs font-medium text-[var(--text-primary)]">
                          Verify your email address
                        </p>
                        <p className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                          Verify {userProfile.email} to secure account recovery.
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleTriggerVerifyEmail()}
                        className="h-8 rounded-lg bg-[var(--accent)] px-3 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50"
                      >
                        Send verification email
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleRefreshVerifyStatus()}
                        className="h-8 rounded-lg border border-[var(--border-subtle)] px-3 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
                      >
                        I&apos;ve verified — Refresh
                      </button>
                    </div>
                  </div>
                )}

                <hr className="border-[var(--border-subtle)]" />

                {/* Sign out & Account deletion */}
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void onSignOut()}
                    className="inline-flex h-9 items-center gap-2 rounded-lg border border-[var(--border-subtle)] px-3.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                    <span>Sign out</span>
                  </button>

                  {!confirmDeleteAccount ? (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => setConfirmDeleteAccount(true)}
                      className="inline-flex h-9 items-center gap-2 rounded-lg border border-[var(--border-subtle)] px-3.5 text-xs font-medium text-[var(--danger)] transition-colors hover:bg-[var(--danger-soft)]"
                    >
                      <UserX className="h-3.5 w-3.5" />
                      <span>Delete account</span>
                    </button>
                  ) : (
                    <div className="w-full rounded-xl bg-[var(--danger-soft)] p-3.5 space-y-2.5 text-xs">
                      <p className="font-medium text-[var(--danger)]">
                        Permanently delete your NexGPT AI account, saved conversations, and personal memories? This action cannot be undone.
                      </p>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleConfirmDeleteAccount()}
                          className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--danger)] px-3 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50"
                        >
                          {isBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                          <span>Confirm permanent account deletion</span>
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => setConfirmDeleteAccount(false)}
                          className="h-8 rounded-lg px-2.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* PERSONAL MEMORY TAB */}
            {activeTab === 'memory' && (
              <div className="space-y-5">
                {/* Enable / Disable Personal Memory */}
                <div className="flex items-start justify-between gap-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-4">
                  <div className="space-y-1">
                    <p className="text-sm font-medium text-[var(--text-primary)]">
                      Persistent Personal Memory
                    </p>
                    <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                      Remember helpful facts about you (name, education, career goals, skills, projects, and response preferences) across all conversations and devices. Personal memories stay separate from your chat history.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    disabled={isBusy}
                    aria-checked={memoryEnabled}
                    aria-label="Toggle persistent personal memory"
                    onClick={async () => {
                      setIsBusy(true);
                      setErrorMsg(null);
                      setFeedbackMsg(null);
                      try {
                        await onToggleMemoryEnabled(!memoryEnabled);
                        setFeedbackMsg(
                          !memoryEnabled
                            ? 'Personal Memory enabled.'
                            : 'Personal Memory paused. Saved entries will not be injected until re-enabled.'
                        );
                      } catch (err) {
                        setErrorMsg(
                          err instanceof Error ? err.message : 'Could not update memory setting.'
                        );
                      } finally {
                        setIsBusy(false);
                      }
                    }}
                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${
                      memoryEnabled ? 'bg-[var(--accent)]' : 'bg-[var(--border-strong)]'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 rounded-full bg-white transition-transform ${
                        memoryEnabled ? 'translate-x-6' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>

                {/* Toolbar: Add Memory + Count */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-medium text-[var(--text-secondary)] tabular-nums">
                    {memories.filter((m) => m.status === 'active').length}{' '}
                    {memories.filter((m) => m.status === 'active').length === 1
                      ? 'saved memory'
                      : 'saved memories'}
                  </p>

                  <button
                    type="button"
                    onClick={() => {
                      setShowAddMemoryForm((prev) => !prev);
                      setErrorMsg(null);
                      setFeedbackMsg(null);
                    }}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 text-xs font-medium text-white transition-colors hover:bg-[var(--accent-hover)]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Add memory</span>
                  </button>
                </div>

                {/* Add Memory Form */}
                {showAddMemoryForm && (
                  <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-3.5">
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <select
                        aria-label="Memory category"
                        value={newMemoryCategory}
                        onChange={(e) => setNewMemoryCategory(e.target.value as MemoryCategory)}
                        className="h-9 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-2.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none sm:w-36"
                      >
                        {VALID_MEMORY_CATEGORIES.map((cat) => (
                          <option key={cat} value={cat}>
                            {cat}
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        maxLength={500}
                        placeholder="e.g., I prefer short, concise answers with bullet points"
                        value={newMemoryText}
                        onChange={(e) => setNewMemoryText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && newMemoryText.trim() && !isBusy) {
                            e.preventDefault();
                            void (async () => {
                              setIsBusy(true);
                              setErrorMsg(null);
                              setFeedbackMsg(null);
                              try {
                                await onAddMemory({
                                  category: newMemoryCategory,
                                  memoryContent: newMemoryText.trim(),
                                });
                                setNewMemoryText('');
                                setShowAddMemoryForm(false);
                                setFeedbackMsg('Memory saved to your account.');
                              } catch (err) {
                                setErrorMsg(
                                  err instanceof Error ? err.message : 'Could not save memory.'
                                );
                              } finally {
                                setIsBusy(false);
                              }
                            })();
                          }
                        }}
                        className="h-9 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                      />
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-[11px] text-[var(--text-secondary)]">
                        Never save passwords, API keys, or financial account numbers.
                      </p>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setShowAddMemoryForm(false);
                            setNewMemoryText('');
                          }}
                          className="h-7 rounded-md px-2.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={isBusy || newMemoryText.trim().length < 2}
                          onClick={async () => {
                            setIsBusy(true);
                            setErrorMsg(null);
                            setFeedbackMsg(null);
                            try {
                              await onAddMemory({
                                category: newMemoryCategory,
                                memoryContent: newMemoryText.trim(),
                              });
                              setNewMemoryText('');
                              setShowAddMemoryForm(false);
                              setFeedbackMsg('Memory saved to your account.');
                            } catch (err) {
                              setErrorMsg(
                                err instanceof Error ? err.message : 'Could not save memory.'
                              );
                            } finally {
                              setIsBusy(false);
                            }
                          }}
                          className="inline-flex h-7 items-center gap-1 rounded-md bg-[var(--accent)] px-3 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50"
                        >
                          {isBusy && <Loader2 className="h-3 w-3 animate-spin" />}
                          <span>Save</span>
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {/* Search & Category Filter */}
                {memories.length > 0 && (
                  <div className="space-y-2.5">
                    <div className="relative">
                      <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                      <input
                        type="text"
                        value={memorySearch}
                        onChange={(e) => setMemorySearch(e.target.value)}
                        placeholder="Search saved memories..."
                        className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] pl-8 pr-3 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                      />
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      {(['All', ...VALID_MEMORY_CATEGORIES] as const).map((cat) => {
                        const isSelected = memoryCategoryFilter === cat;
                        return (
                          <button
                            key={cat}
                            type="button"
                            onClick={() => setMemoryCategoryFilter(cat)}
                            className={`rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                              isSelected
                                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                                : 'border-[var(--border-subtle)] bg-[var(--bg-main)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                            }`}
                          >
                            {cat}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Memory List */}
                {filteredMemories.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-6 text-center">
                    <Brain className="mx-auto h-6 w-6 text-[var(--text-muted)]" />
                    <p className="mt-2 text-xs font-medium text-[var(--text-primary)]">
                      {memories.length === 0
                        ? 'No personal memories saved yet'
                        : 'No memories match your search'}
                    </p>
                    <p className="mt-1 text-[11px] text-[var(--text-secondary)]">
                      {memories.length === 0
                        ? 'Tell NexGPT things like "My name is Alex, remember this" or "I prefer short answers", or add a memory above.'
                        : 'Try a different keyword or select "All" categories.'}
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {filteredMemories.map((mem) => {
                      const isEditing = editingMemoryId === mem.memoryId;
                      const isItemBusy = busyMemoryId === mem.memoryId;
                      const updatedLabel = new Date(mem.updatedAt).toLocaleDateString(undefined, {
                        month: 'short',
                        day: 'numeric',
                        year: 'numeric',
                      });

                      return (
                        <div
                          key={mem.memoryId}
                          className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-3 transition-colors hover:border-[var(--border-strong)]"
                        >
                          {isEditing ? (
                            <div className="space-y-2.5">
                              <div className="flex flex-col gap-2 sm:flex-row">
                                <select
                                  aria-label="Edit memory category"
                                  value={editingMemoryCategory}
                                  onChange={(e) =>
                                    setEditingMemoryCategory(e.target.value as MemoryCategory)
                                  }
                                  className="h-8 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none sm:w-32"
                                >
                                  {VALID_MEMORY_CATEGORIES.map((cat) => (
                                    <option key={cat} value={cat}>
                                      {cat}
                                    </option>
                                  ))}
                                </select>
                                <input
                                  type="text"
                                  maxLength={500}
                                  value={editingMemoryText}
                                  onChange={(e) => setEditingMemoryText(e.target.value)}
                                  className="h-8 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-2.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                                />
                              </div>
                              <div className="flex items-center justify-end gap-1.5">
                                <button
                                  type="button"
                                  disabled={isItemBusy}
                                  onClick={() => setEditingMemoryId(null)}
                                  className="h-7 rounded-md px-2.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  disabled={isItemBusy || editingMemoryText.trim().length < 2}
                                  onClick={async () => {
                                    setBusyMemoryId(mem.memoryId);
                                    setErrorMsg(null);
                                    setFeedbackMsg(null);
                                    try {
                                      await onUpdateMemory(mem.memoryId, {
                                        category: editingMemoryCategory,
                                        memoryContent: editingMemoryText.trim(),
                                      });
                                      setEditingMemoryId(null);
                                      setFeedbackMsg('Memory updated.');
                                    } catch (err) {
                                      setErrorMsg(
                                        err instanceof Error
                                          ? err.message
                                          : 'Could not update memory.'
                                      );
                                    } finally {
                                      setBusyMemoryId(null);
                                    }
                                  }}
                                  className="inline-flex h-7 items-center gap-1 rounded-md bg-[var(--accent)] px-2.5 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50"
                                >
                                  {isItemBusy ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : (
                                    <Check className="h-3 w-3" />
                                  )}
                                  <span>Save</span>
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="flex items-start justify-between gap-3">
                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="rounded-md bg-[var(--bg-sidebar)] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[var(--text-secondary)] border border-[var(--border-subtle)]">
                                    {mem.category}
                                  </span>
                                  <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
                                    Updated {updatedLabel}
                                  </span>
                                </div>
                                <p className="text-xs leading-relaxed text-[var(--text-primary)] break-words">
                                  {mem.memoryContent}
                                </p>
                              </div>

                              <div className="flex shrink-0 items-center gap-1">
                                <button
                                  type="button"
                                  disabled={isItemBusy}
                                  aria-label={`Edit memory: ${mem.memoryContent}`}
                                  onClick={() => {
                                    setEditingMemoryId(mem.memoryId);
                                    setEditingMemoryCategory(mem.category);
                                    setEditingMemoryText(mem.memoryContent);
                                    setErrorMsg(null);
                                    setFeedbackMsg(null);
                                  }}
                                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                >
                                  <Pencil className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  disabled={isItemBusy}
                                  aria-label={`Delete memory: ${mem.memoryContent}`}
                                  onClick={async () => {
                                    setBusyMemoryId(mem.memoryId);
                                    setErrorMsg(null);
                                    setFeedbackMsg(null);
                                    try {
                                      await onDeleteMemory(mem.memoryId);
                                      setFeedbackMsg('Memory permanently removed.');
                                    } catch (err) {
                                      setErrorMsg(
                                        err instanceof Error
                                          ? err.message
                                          : 'Could not delete memory.'
                                      );
                                    } finally {
                                      setBusyMemoryId(null);
                                    }
                                  }}
                                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                                >
                                  {isItemBusy ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                  ) : (
                                    <Trash2 className="h-3.5 w-3.5" />
                                  )}
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Clear All Memories */}
                <div className="border-t border-[var(--border-subtle)] pt-4">
                  {!confirmClearMemories ? (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-[11px] text-[var(--text-secondary)]">
                        Clearing personal memories does not delete your chat history.
                      </p>
                      <button
                        type="button"
                        disabled={memories.length === 0 || isBusy}
                        onClick={() => setConfirmClearMemories(true)}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] px-3 text-xs font-medium text-[var(--danger)] transition-colors hover:bg-[var(--danger-soft)] disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap shrink-0"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>Clear all memories</span>
                      </button>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--danger-soft)] p-3 text-xs">
                      <span className="font-medium text-[var(--danger)]">
                        Permanently clear all {memories.length} personal memories? Your conversations will stay intact.
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={async () => {
                            setIsBusy(true);
                            setErrorMsg(null);
                            setFeedbackMsg(null);
                            try {
                              await onClearAllMemories();
                              setConfirmClearMemories(false);
                              setFeedbackMsg('All personal memories permanently cleared.');
                            } catch (err) {
                              setErrorMsg(
                                err instanceof Error
                                  ? err.message
                                  : 'Could not clear personal memories.'
                              );
                            } finally {
                              setIsBusy(false);
                            }
                          }}
                          className="inline-flex h-7 items-center gap-1 rounded-md bg-[var(--danger)] px-2.5 font-medium text-white hover:opacity-90 disabled:opacity-50"
                        >
                          {isBusy && <Loader2 className="h-3 w-3 animate-spin" />}
                          <span>Confirm clear</span>
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => setConfirmClearMemories(false)}
                          className="h-7 rounded-md px-2 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* VOICE & SPEECH TAB */}
            {activeTab === 'voice' && (
              <div className="space-y-6">
                {/* 1. Enable / Disable Read Aloud */}
                <div className="flex items-start justify-between gap-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-4">
                  <div className="space-y-1">
                    <p className="text-sm font-medium text-[var(--text-primary)]">
                      Response Read Aloud (Text-to-Speech)
                    </p>
                    <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                      Display a speaker button at the top-right corner of every AI response to read complete answers aloud with natural sentence prosody and mathematical expression phrasing.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={settings.ttsEnabled !== false}
                    aria-label="Toggle response read aloud"
                    onClick={() => {
                      const nextEnabled = settings.ttsEnabled === false;
                      if (!nextEnabled) {
                        ttsController.stop();
                      }
                      void onUpdateSettings({ ttsEnabled: nextEnabled });
                    }}
                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
                      settings.ttsEnabled !== false
                        ? 'bg-[var(--accent)]'
                        : 'bg-[var(--border-strong)]'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 rounded-full bg-white transition-transform ${
                        settings.ttsEnabled !== false ? 'translate-x-6' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>

                {/* 2. Automatic Multilingual Speech Detection & Language Samples */}
                <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-4">
                  <div className="flex items-start justify-between gap-4">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <Globe className="h-4 w-4 text-[var(--accent)]" />
                        <p className="text-sm font-medium text-[var(--text-primary)]">
                          Automatic Language Detection
                        </p>
                      </div>
                      <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                        Automatically detect response language and synthesize speech with Google Gemini TTS across English, Hindi (हिन्दी), Marathi (मराठी), Urdu (اردو), Arabic (العربية), French, Spanish, German, Chinese (中文), Japanese (日本語), and more.
                      </p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={settings.ttsAutoDetectLanguage !== false}
                      aria-label="Toggle automatic language detection for speech"
                      onClick={() =>
                        void onUpdateSettings({
                          ttsAutoDetectLanguage: settings.ttsAutoDetectLanguage === false,
                        })
                      }
                      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
                        settings.ttsAutoDetectLanguage !== false
                          ? 'bg-[var(--accent)]'
                          : 'bg-[var(--border-strong)]'
                      }`}
                    >
                      <span
                        className={`inline-block h-4 w-4 rounded-full bg-white transition-transform ${
                          settings.ttsAutoDetectLanguage !== false
                            ? 'translate-x-6'
                            : 'translate-x-1'
                        }`}
                      />
                    </button>
                  </div>

                  {/* Multilingual Preview Buttons */}
                  <div className="pt-1">
                    <p className="mb-2 text-[11px] font-medium text-[var(--text-secondary)]">
                      Preview multilingual Gemini Kore speech synthesis:
                    </p>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                      {(
                        [
                          'en',
                          'hi',
                          'mr',
                          'ur',
                          'ar',
                          'fr',
                          'es',
                          'de',
                          'zh',
                          'ja',
                        ] as PreviewSampleLanguageCode[]
                      ).map((langCode) => {
                        const langInfo = MULTILINGUAL_SAMPLE_PHRASES[langCode];
                        const defaultVoiceId: TTSVoiceId = isValidTTSVoiceId(
                          settings.ttsDefaultVoice
                        )
                          ? settings.ttsDefaultVoice
                          : 'kore';
                        const previewId = `preview:${defaultVoiceId}:${langCode}`;
                        const isPlayingThis =
                          ttsGlobalState.activeMessageId === previewId &&
                          (ttsGlobalState.status === 'playing' ||
                            ttsGlobalState.status === 'loading');

                        return (
                          <button
                            key={langCode}
                            type="button"
                            onClick={() =>
                              void ttsController.previewVoice({
                                voiceId: defaultVoiceId,
                                languageCode: langCode,
                                settings,
                                previewId,
                              })
                            }
                            className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs font-medium transition-colors ${
                              isPlayingThis
                                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                                : 'border-[var(--border-subtle)] bg-[var(--bg-main)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                            }`}
                          >
                            <span className="truncate">
                              {langInfo.label}{' '}
                              <span className="text-[11px] text-[var(--text-secondary)]">
                                ({langInfo.nativeLabel})
                              </span>
                            </span>
                            {isPlayingThis ? (
                              ttsGlobalState.status === 'loading' ? (
                                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                              ) : (
                                <Square className="h-3 w-3 shrink-0 fill-current" />
                              )
                            ) : (
                              <Play className="h-3 w-3 shrink-0 fill-current" />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* 3. Default Voice Preference & Voice Preview */}
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-medium text-[var(--text-primary)]">
                        Default Voice Identity
                      </h3>
                      <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                        Choose your preferred default neural voice and preview its tone.
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-2.5">
                    {NEXGPT_VOICE_LIST.map((voice) => {
                      const currentDefault: TTSVoiceId = isValidTTSVoiceId(settings.ttsDefaultVoice)
                        ? settings.ttsDefaultVoice
                        : 'kore';
                      const isSelected = currentDefault === voice.id;
                      const previewId = `preview:voice:${voice.id}`;
                      const isPreviewActive =
                        ttsGlobalState.activeMessageId === previewId &&
                        (ttsGlobalState.status === 'playing' ||
                          ttsGlobalState.status === 'loading');

                      return (
                        <div
                          key={voice.id}
                          className={`flex items-center justify-between gap-3 rounded-xl border p-3.5 transition-colors ${
                            isSelected
                              ? 'border-[var(--accent)] bg-[var(--accent-soft)]/50'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-main)] hover:border-[var(--border-strong)]'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              const nextModelMap = {
                                ...DEFAULT_MODEL_VOICE_MAP,
                                ...(settings.ttsModelVoices || {}),
                                'gemini-3.5-flash-lite': voice.id,
                              };
                              void onUpdateSettings({
                                ttsDefaultVoice: voice.id,
                                ttsModelVoices: nextModelMap,
                              });
                            }}
                            className="flex min-w-0 flex-1 items-start gap-3 text-left"
                          >
                            <div
                              className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                                isSelected
                                  ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                                  : 'border-[var(--border-strong)]'
                              }`}
                            >
                              {isSelected && <Check className="h-2.5 w-2.5" />}
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-xs font-semibold text-[var(--text-primary)]">
                                  {voice.name}
                                </span>
                                <span className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
                                  {voice.accentLabel}
                                </span>
                              </div>
                              <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                                {voice.tagline}
                              </p>
                            </div>
                          </button>

                          <button
                            type="button"
                            onClick={() =>
                              void ttsController.previewVoice({
                                voiceId: voice.id,
                                languageCode: 'en',
                                settings,
                                previewId,
                              })
                            }
                            aria-label={`Preview ${voice.name} voice`}
                            className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors ${
                              isPreviewActive
                                ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                                : 'border-[var(--border-subtle)] bg-[var(--bg-sidebar)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                            }`}
                          >
                            {isPreviewActive ? (
                              ttsGlobalState.status === 'loading' ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Square className="h-3 w-3 fill-current" />
                              )
                            ) : (
                              <Play className="h-3 w-3 fill-current" />
                            )}
                            <span>{isPreviewActive ? 'Stop' : 'Preview'}</span>
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <hr className="border-[var(--border-subtle)]" />

                {/* 4. Model-Specific Voice Identities */}
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-medium text-[var(--text-primary)]">
                        Model-Specific Voice Preferences
                      </h3>
                      <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                        Each NexGPT AI model profile has its own distinct default voice identity. Switching models automatically switches to that model&apos;s assigned voice.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        void onUpdateSettings({
                          ttsDefaultVoice: 'kore',
                          ttsModelVoices: { ...DEFAULT_MODEL_VOICE_MAP },
                          preferredModelProfile: 'gemini-3.5-flash-lite',
                        })
                      }
                      className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-2.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                      <RotateCcw className="h-3 w-3" />
                      <span>Reset model voices</span>
                    </button>
                  </div>

                  <div className="space-y-2.5">
                    {NEXGPT_MODEL_PROFILES.map((modelProfile) => {
                      const assignedVoiceId: TTSVoiceId =
                        settings.ttsModelVoices &&
                        isValidTTSVoiceId(settings.ttsModelVoices[modelProfile.id])
                          ? settings.ttsModelVoices[modelProfile.id]
                          : modelProfile.defaultVoiceId;
                      const assignedVoice = NEXGPT_VOICE_PROFILES[assignedVoiceId];
                      const isActiveProfile =
                        (settings.preferredModelProfile || 'gemini-3.5-flash-lite') ===
                        modelProfile.id;
                      const previewId = `preview:model:${modelProfile.id}`;
                      const isPreviewActive =
                        ttsGlobalState.activeMessageId === previewId &&
                        (ttsGlobalState.status === 'playing' ||
                          ttsGlobalState.status === 'loading');

                      return (
                        <div
                          key={modelProfile.id}
                          className={`rounded-xl border p-3.5 transition-colors ${
                            isActiveProfile
                              ? 'border-[var(--accent)] bg-[var(--bg-sidebar)]'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-main)]'
                          }`}
                        >
                          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-xs font-semibold text-[var(--text-primary)]">
                                  {modelProfile.name}
                                </span>
                                <span className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
                                  {modelProfile.badge}
                                </span>
                                {isActiveProfile && (
                                  <span className="rounded-md bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--accent)]">
                                    Active Profile
                                  </span>
                                )}
                              </div>
                              <p className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                                {modelProfile.description} · Assigned voice:{' '}
                                <strong className="font-medium text-[var(--text-primary)]">
                                  {assignedVoice.name}
                                </strong>
                              </p>
                            </div>

                            <div className="flex flex-wrap items-center gap-2 shrink-0">
                              {!isActiveProfile && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    void onUpdateSettings({
                                      preferredModelProfile: modelProfile.id,
                                    })
                                  }
                                  className="h-8 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-2.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                >
                                  Use Profile
                                </button>
                              )}

                              <select
                                aria-label={`Voice for ${modelProfile.name}`}
                                value={assignedVoiceId}
                                onChange={(e) => {
                                  const nextVoice = e.target.value as TTSVoiceId;
                                  if (!isValidTTSVoiceId(nextVoice)) return;
                                  const nextMap = {
                                    ...DEFAULT_MODEL_VOICE_MAP,
                                    ...(settings.ttsModelVoices || {}),
                                    [modelProfile.id]: nextVoice,
                                  };
                                  void onUpdateSettings({
                                    ttsModelVoices: nextMap,
                                    ...(modelProfile.id === 'gemini-3.5-flash-lite'
                                      ? { ttsDefaultVoice: nextVoice }
                                      : {}),
                                  });
                                }}
                                className="h-8 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-2.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                              >
                                {NEXGPT_VOICE_LIST.map((v) => (
                                  <option key={v.id} value={v.id}>
                                    {v.name} ({v.accentLabel.split(' ')[0]})
                                  </option>
                                ))}
                              </select>

                              <button
                                type="button"
                                onClick={() =>
                                  void ttsController.previewVoice({
                                    voiceId: assignedVoiceId,
                                    languageCode: 'en',
                                    settings,
                                    previewId,
                                  })
                                }
                                aria-label={`Preview ${modelProfile.name} voice`}
                                className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border transition-colors ${
                                  isPreviewActive
                                    ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                                    : 'border-[var(--border-subtle)] bg-[var(--bg-main)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                                }`}
                              >
                                {isPreviewActive ? (
                                  ttsGlobalState.status === 'loading' ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                  ) : (
                                    <Square className="h-3 w-3 fill-current" />
                                  )
                                ) : (
                                  <Play className="h-3 w-3 fill-current" />
                                )}
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <hr className="border-[var(--border-subtle)]" />

                {/* 5. Speaking Speed & Voice Pitch Controls */}
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  {/* Speaking Speed */}
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <label
                        htmlFor="tts-speed-slider"
                        className="text-xs font-semibold text-[var(--text-primary)]"
                      >
                        Speaking Speed
                      </label>
                      <span className="rounded-md bg-[var(--bg-main)] px-2 py-0.5 text-xs font-semibold tabular-nums text-[var(--accent)] border border-[var(--border-subtle)]">
                        {(settings.ttsSpeed ?? 1.0).toFixed(2)}x
                      </span>
                    </div>
                    <input
                      id="tts-speed-slider"
                      type="range"
                      min={0.75}
                      max={1.5}
                      step={0.05}
                      value={settings.ttsSpeed ?? 1.0}
                      onChange={(e) =>
                        void onUpdateSettings({
                          ttsSpeed: Number(parseFloat(e.target.value).toFixed(2)),
                        })
                      }
                      className="w-full accent-[var(--accent)] cursor-pointer"
                    />
                    <div className="flex items-center justify-between gap-1">
                      {[0.75, 0.9, 1.0, 1.15, 1.25, 1.5].map((preset) => {
                        const isCurrent = Math.abs((settings.ttsSpeed ?? 1.0) - preset) < 0.02;
                        return (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => void onUpdateSettings({ ttsSpeed: preset })}
                            className={`rounded-md px-1.5 py-1 text-[10px] font-medium tabular-nums transition-colors ${
                              isCurrent
                                ? 'bg-[var(--accent)] text-white'
                                : 'bg-[var(--bg-main)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                            }`}
                          >
                            {preset}x
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Voice Pitch */}
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <label
                        htmlFor="tts-pitch-slider"
                        className="text-xs font-semibold text-[var(--text-primary)]"
                      >
                        Voice Pitch
                      </label>
                      <span className="rounded-md bg-[var(--bg-main)] px-2 py-0.5 text-xs font-semibold tabular-nums text-[var(--accent)] border border-[var(--border-subtle)]">
                        {(settings.ttsPitch ?? 1.0).toFixed(2)}
                      </span>
                    </div>
                    <input
                      id="tts-pitch-slider"
                      type="range"
                      min={0.75}
                      max={1.25}
                      step={0.05}
                      value={settings.ttsPitch ?? 1.0}
                      onChange={(e) =>
                        void onUpdateSettings({
                          ttsPitch: Number(parseFloat(e.target.value).toFixed(2)),
                        })
                      }
                      className="w-full accent-[var(--accent)] cursor-pointer"
                    />
                    <div className="flex items-center justify-between gap-1">
                      {[
                        { label: 'Deep (0.85)', value: 0.85 },
                        { label: 'Natural (1.0)', value: 1.0 },
                        { label: 'Bright (1.15)', value: 1.15 },
                      ].map((preset) => {
                        const isCurrent =
                          Math.abs((settings.ttsPitch ?? 1.0) - preset.value) < 0.03;
                        return (
                          <button
                            key={preset.value}
                            type="button"
                            onClick={() => void onUpdateSettings({ ttsPitch: preset.value })}
                            className={`rounded-md px-2 py-1 text-[10px] font-medium transition-colors ${
                              isCurrent
                                ? 'bg-[var(--accent)] text-white'
                                : 'bg-[var(--bg-main)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                            }`}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* GENERAL TAB */}
            {activeTab === 'general' && (
              <div className="space-y-6">
                {/* Display name */}
                <div>
                  <label
                    htmlFor="general-display-name"
                    className="block text-sm font-medium text-[var(--text-primary)]"
                  >
                    Display name
                  </label>
                  <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                    Used to personalize your NexGPT AI welcome greeting across devices.
                  </p>
                  <div className="mt-2 flex items-center gap-2">
                    <input
                      id="general-display-name"
                      type="text"
                      maxLength={80}
                      value={nameInput}
                      onChange={(e) => setNameInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void handleSaveName();
                        }
                      }}
                      className="h-9 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 text-sm text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleSaveName()}
                      className="h-9 rounded-lg bg-[var(--accent)] px-3.5 text-xs font-medium text-white transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-50 whitespace-nowrap shrink-0"
                    >
                      Save
                    </button>
                  </div>
                </div>

                <hr className="border-[var(--border-subtle)]" />

                {/* Enter-to-send */}
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <p className="text-sm font-medium text-[var(--text-primary)]">
                      Press Enter to send
                    </p>
                    <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                      When enabled, Enter sends your message and Shift + Enter inserts a new line.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={settings.enterToSend}
                    aria-label="Toggle press Enter to send"
                    onClick={() => void onUpdateSettings({ enterToSend: !settings.enterToSend })}
                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
                      settings.enterToSend ? 'bg-[var(--accent)]' : 'bg-[var(--border-strong)]'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 rounded-full bg-white transition-transform ${
                        settings.enterToSend ? 'translate-x-6' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>

                <hr className="border-[var(--border-subtle)]" />

                {/* Conversation management */}
                <div className="space-y-4">
                  <div>
                    <p className="text-sm font-medium text-[var(--text-primary)]">
                      Conversation history
                    </p>
                    <p className="mt-0.5 text-xs text-[var(--text-secondary)] tabular-nums">
                      {conversationCount === 0
                        ? 'No conversations stored in your account.'
                        : `${conversationCount} ${
                            conversationCount === 1 ? 'conversation' : 'conversations'
                          } synced to your account across devices.`}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      disabled={conversationCount === 0 || isBusy}
                      onClick={() => void onExportConversations()}
                      className="inline-flex h-9 items-center gap-2 rounded-lg border border-[var(--border-subtle)] px-3.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap shrink-0"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>Export history</span>
                    </button>

                    {!confirmClear ? (
                      <button
                        type="button"
                        disabled={conversationCount === 0 || isBusy}
                        onClick={() => setConfirmClear(true)}
                        className="inline-flex h-9 items-center gap-2 rounded-lg border border-[var(--border-subtle)] px-3.5 text-xs font-medium text-[var(--danger)] transition-colors hover:bg-[var(--danger-soft)] disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap shrink-0"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>Delete all conversations</span>
                      </button>
                    ) : (
                      <div className="flex flex-wrap items-center gap-2 rounded-lg bg-[var(--danger-soft)] px-3 py-2 text-xs">
                        <span className="font-medium text-[var(--danger)]">
                          Permanently delete all {conversationCount} chats from your account?
                        </span>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={async () => {
                            setIsBusy(true);
                            try {
                              await onClearAllConversations();
                              setConfirmClear(false);
                              setFeedbackMsg('All conversations deleted.');
                            } finally {
                              setIsBusy(false);
                            }
                          }}
                          className="rounded-md bg-[var(--danger)] px-2.5 py-1 font-medium text-white hover:opacity-90"
                        >
                          Confirm delete
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmClear(false)}
                          className="rounded-md px-2 py-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        >
                          Cancel
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* APPEARANCE TAB */}
            {activeTab === 'appearance' && (
              <div className="space-y-5">
                <div>
                  <h3 className="text-sm font-medium text-[var(--text-primary)]">Theme</h3>
                  <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                    Choose how NexGPT AI looks. Your preference is saved to your account and synced across devices.
                  </p>

                  <div
                    role="radiogroup"
                    aria-label="Theme selection"
                    className="mt-4 grid grid-cols-3 gap-2.5"
                  >
                    {THEME_OPTIONS.map((option) => {
                      const Icon = option.icon;
                      const isActive = theme === option.value;
                      return (
                        <button
                          key={option.value}
                          type="button"
                          role="radio"
                          aria-checked={isActive}
                          onClick={() => void handleThemeSelect(option.value)}
                          className={`flex flex-col items-center justify-center gap-2 rounded-xl border p-4 text-xs font-medium transition-colors ${
                            isActive
                              ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-main)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          <Icon className="h-5 w-5" />
                          <span>{option.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            {/* ABOUT TAB */}
            {activeTab === 'about' && (
              <div className="space-y-5">
                <div className="flex items-center gap-3.5">
                  <NexGPTLogo size={42} />
                  <div>
                    <h3 className="text-lg font-semibold tracking-tight text-[var(--text-primary)]">
                      NexGPT AI
                    </h3>
                    <p className="text-xs text-[var(--text-secondary)]">
                      Version 4.0.0 · Intelligence, Beyond Limits.
                    </p>
                  </div>
                </div>

                <p className="text-sm leading-relaxed text-[var(--text-secondary)]">
                  NexGPT AI is a free-to-use, independent multimodal AI conversational assistant
                  supporting text, voice transcription, camera capture, images, videos, and document
                  analysis with responsive mobile and desktop rendering.
                </p>

                <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-4 text-sm text-[var(--text-primary)]">
                  <p className="font-medium">Created with ❤️ by Mohammed Farhan.</p>
                  <p className="text-xs text-[var(--text-secondary)]">
                    Independent AI-powered chatbot project · Free for all users.
                  </p>
                  <p className="pt-1 text-xs text-[var(--text-secondary)]">© 2026 NexGPT AI.</p>
                </div>

                <div className="flex items-center gap-4 border-t border-[var(--border-subtle)] pt-4 text-xs">
                  <button
                    type="button"
                    onClick={() => setActiveTab('privacy')}
                    className="font-medium text-[var(--accent)] underline underline-offset-4 hover:text-[var(--accent-hover)]"
                  >
                    Privacy Policy
                  </button>
                  <span aria-hidden="true" className="text-[var(--text-muted)]">
                    ·
                  </span>
                  <button
                    type="button"
                    onClick={() => setActiveTab('privacy')}
                    className="font-medium text-[var(--accent)] underline underline-offset-4 hover:text-[var(--accent-hover)]"
                  >
                    Terms of Service
                  </button>
                </div>
              </div>
            )}

            {/* PRIVACY & TERMS TAB */}
            {activeTab === 'privacy' && (
              <div className="space-y-5 text-sm leading-relaxed text-[var(--text-secondary)]">
                <section className="space-y-2">
                  <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                    Privacy Policy & Data Retention
                  </h3>
                  <p>
                    Your account profile, personal memories, conversation history, and attachment
                    metadata are stored securely in Cloud Firestore and isolated strictly to your
                    authenticated user ID using zero-trust security rules. You can view, edit,
                    disable, or permanently delete your personal memories at any time in Settings
                    &gt; Memory. We do not sell user data or share personal memories across accounts.
                  </p>
                  <p>
                    Uploaded media and documents are validated on the server, stored in isolated
                    private ephemeral storage for active multimodal analysis, and automatically
                    purged when you delete a conversation, delete an attachment, or after the
                    ephemeral retention window expires. Voice recordings are processed transiently
                    for speech-to-text transcription and are never permanently stored.
                  </p>
                  <p>
                    <strong>Location Awareness &amp; Universal Link Understanding:</strong> Browser
                    location is never requested automatically and is only used when you explicitly
                    click &ldquo;Allow Location Access&rdquo; for a location-dependent query. Live
                    coordinates remain strictly in volatile session memory, are never saved to
                    browser storage or chat logs, and permission can be revoked anytime via your
                    browser&apos;s Site Settings &rarr; Location. Public webpage, PDF, and video
                    links shared in chat are fetched server-side with strict SSRF network guards
                    without bypassing logins, paywalls, CAPTCHAs, or DRM controls.
                  </p>
                </section>

                <hr className="border-[var(--border-subtle)]" />

                <section className="space-y-2">
                  <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                    Terms of Service
                  </h3>
                  <p>
                    NexGPT AI is provided free of charge as a general-purpose informational and
                    productivity assistant. AI-generated outputs may occasionally contain
                    inaccuracies—please verify critical medical, legal, financial, or
                    security-sensitive information independently.
                  </p>
                  <p>
                    Do not submit passwords, private keys, or sensitive personal credentials in
                    chat messages. Automated scraping or abuse of platform quotas is prohibited.
                  </p>
                  <p className="pt-1 text-xs text-[var(--text-muted)]">
                    © 2026 NexGPT AI · Created with ❤️ by Mohammed Farhan.
                  </p>
                </section>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
