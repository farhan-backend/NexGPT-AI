import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  deleteUser,
  onAuthStateChanged,
  sendEmailVerification,
  signOut,
  updateProfile,
} from 'firebase/auth';
import type { User } from 'firebase/auth';
import {
  AlertTriangle,
  Brain,
  CheckCircle2,
  EyeOff,
  Loader2,
  Mail,
  X,
} from 'lucide-react';
import { AccessDeniedPage } from './components/AccessDeniedPage';
import { AdminPanel } from './components/AdminPanel';
import { AuthScreen } from './components/AuthScreen';
import { CameraModal } from './components/CameraModal';
import { ChatHeader } from './components/ChatHeader';
import { ChatInput } from './components/ChatInput';
import type { ChatInputHandle } from './components/ChatInput';
import { ChatWindow } from './components/ChatWindow';
import { NexGPTLogo } from './components/NexGPTLogo';
import { SettingsPanel } from './components/SettingsPanel';
import { Sidebar } from './components/Sidebar';
import { WelcomeScreen } from './components/WelcomeScreen';
import { useTheme } from './context/ThemeProvider';
import { useMobileViewport } from './hooks/useMobileViewport';
import { auth } from './lib/firebase';
import {
  AIServiceError,
  cleanupServerAttachments,
  clearAllUserMemoriesApi,
  deleteServerAttachment,
  deleteUserMemoryApi,
  extractVideoMetadataAndFrames,
  requestConversationTitle,
  saveUserMemoryApi,
  setMemoryEnabledApi,
  streamChatResponse,
  updateUserMemoryApi,
  uploadMultimodalAttachment,
  verifyAdminAccessOnServer,
  verifyServerSession,
} from './services/aiService';
import type { ApiChatMessage, StreamMode } from './services/aiService';
import {
  createId,
  deriveQuickTitle,
  exportConversationsToFile,
  loadActiveConversationId,
  loadUserSettings,
  saveActiveConversationId,
  saveUserSettings,
} from './services/conversationManager';
import {
  createFirestoreConversation,
  deleteAllUserConversations,
  deleteFirestoreConversation,
  deleteFirestoreMessagesByIds,
  deleteUserAccountData,
  detectAuthProvider,
  ensureUserProfile,
  fetchAllUserConversationsWithMessages,
  saveFirestoreAttachmentMetadata,
  saveFirestoreMessage,
  subscribeToConversationAttachments,
  subscribeToConversationMessages,
  subscribeToUserConversations,
  subscribeToUserMemories,
  updateFirestoreConversationPin,
  updateFirestoreConversationTitle,
  updateFirestoreMessageContent,
  updateFirestoreMessageFeedback,
  updateUserProfilePreferences,
} from './services/firestoreService';
import {
  LOCATION_REVOKE_HELP,
  requestCurrentBrowserLocation,
} from './services/locationService';
import { ttsController } from './services/ttsService';
import type {
  AppRoute,
  AttachmentCategory,
  ChatErrorState,
  ChatMessage,
  ComposerAttachment,
  Conversation,
  LinkSourceItem,
  LocationPermissionPrompt,
  MapDataPayload,
  MemoryCategory,
  MemorySuggestion,
  MemoryTurnEvent,
  MessageAttachmentSummary,
  MessageFeedback,
  SettingsTab,
  ThemePreference,
  UserLocationPoint,
  UserMemory,
  UserProfileRecord,
  UserSettings,
} from './types/chat';

interface RetryContext {
  conversationId: string;
  assistantMessageId: string;
  assistantOrder: number;
  historyForApi: ApiChatMessage[];
  mode: StreamMode;
  detectedLanguage?: string | null;
  existingAssistantContent?: string;
  originalUserDraft?: string;
  isIncognito?: boolean;
  userLocation?: UserLocationPoint | null;
}

function inferClientAttachmentCategory(file: File): AttachmentCategory {
  const mime = (file.type || '').toLowerCase();
  const name = file.name.toLowerCase();
  if (
    mime.startsWith('image/') ||
    /\.(jpg|jpeg|png|webp|heic|heif)$/i.test(name)
  ) {
    return 'image';
  }
  if (mime.startsWith('video/') || /\.(mp4|mov|webm)$/i.test(name)) {
    return 'video';
  }
  return 'document';
}

function resolveRouteFromPathname(pathname: string): AppRoute {
  const normalized = pathname.toLowerCase();
  if (normalized.startsWith('/login')) return '/login';
  if (normalized.startsWith('/settings')) return '/settings';
  if (normalized.startsWith('/account')) return '/account';
  if (normalized.startsWith('/admin')) return '/admin';
  return '/chat';
}

export default function App() {
  const { theme, setTheme } = useTheme();

  // Authentication & Profile state
  const [authReady, setAuthReady] = useState(false);
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [userProfile, setUserProfile] = useState<UserProfileRecord | null>(null);
  const [emailVerified, setEmailVerified] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [adminAuthChecked, setAdminAuthChecked] = useState(false);
  const [isAdminRoute, setIsAdminRoute] = useState(() =>
    typeof window !== 'undefined'
      ? resolveRouteFromPathname(window.location.pathname) === '/admin'
      : false
  );
  const [accessDenied, setAccessDenied] = useState(false);
  const [verifyBannerStatus, setVerifyBannerStatus] = useState<string | null>(null);
  const preferredNameRef = useRef<string | undefined>(undefined);
  const [needsDisplayNameModal, setNeedsDisplayNameModal] = useState(false);
  const [onboardingNameInput, setOnboardingNameInput] = useState('');
  const [onboardingNameError, setOnboardingNameError] = useState<string | null>(null);
  const [isSavingOnboardingName, setIsSavingOnboardingName] = useState(false);

  // Conversations & Active Chat state
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [conversationLimit, setConversationLimit] = useState(100);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(() =>
    loadActiveConversationId()
  );
  const [activeMessages, setActiveMessages] = useState<ChatMessage[]>([]);
  const [conversationMessagesCache, setConversationMessagesCache] = useState<
    Record<string, ChatMessage[]>
  >({});
  const [streamingMessage, setStreamingMessage] = useState<ChatMessage | null>(null);

  // Incognito Mode (temporary non-persistent session) state
  const [isIncognitoMode, setIsIncognitoMode] = useState(false);
  const [incognitoConversationId, setIncognitoConversationId] = useState<string>(() =>
    `incognito_${createId()}`
  );
  const [incognitoMessages, setIncognitoMessages] = useState<ChatMessage[]>([]);
  const [pendingIncognitoExitAction, setPendingIncognitoExitAction] = useState<
    (() => void) | null
  >(null);

  // Composer, Attachments, Camera & Voice state (draft text lives isolated inside ChatInput for 0ms typing latency)
  const [composerAttachments, setComposerAttachments] = useState<ComposerAttachment[]>([]);
  const [isCameraModalOpen, setIsCameraModalOpen] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [error, setError] = useState<ChatErrorState | null>(null);
  const [settings, setSettings] = useState<UserSettings>(() => loadUserSettings());

  // Session-only interactive maps, link source citations, and transient location prompts
  // Raw GPS coordinates are held strictly in volatile memory ref and never persisted.
  const [sessionMessageMaps, setSessionMessageMaps] = useState<Record<string, MapDataPayload>>({});
  const [sessionMessageLinkSources, setSessionMessageLinkSources] = useState<
    Record<string, LinkSourceItem[]>
  >({});
  const [sessionLocationPrompts, setSessionLocationPrompts] = useState<
    Record<string, LocationPermissionPrompt>
  >({});
  const [mapsQuotaExceededBanner, setMapsQuotaExceededBanner] = useState(false);

  // Persistent Cross-Chat Personal Memory state (strictly isolated per authenticated UID)
  const [userMemories, setUserMemories] = useState<UserMemory[]>([]);
  const [memoryEnabled, setMemoryEnabled] = useState<boolean>(true);
  const [pendingMemorySuggestions, setPendingMemorySuggestions] = useState<MemorySuggestion[]>([]);
  const [memoryNotice, setMemoryNotice] = useState<string | null>(null);
  const memoryNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Local map of messageId -> rich attachment previews for current session
  const [sessionMessageAttachments, setSessionMessageAttachments] = useState<
    Record<string, MessageAttachmentSummary[]>
  >({});
  // Persisted map of messageId -> attachment metadata loaded from Firestore
  const [firestoreMessageAttachments, setFirestoreMessageAttachments] = useState<
    Record<string, MessageAttachmentSummary[]>
  >({});

  // Layout & Modal Routing state
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);
  const [settingsModal, setSettingsModal] = useState<{ open: boolean; tab: SettingsTab }>({
    open: false,
    tab: 'general',
  });
  const [adminModalOpen, setAdminModalOpen] = useState(false);

  const chatInputRef = useRef<ChatInputHandle | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const uploadAbortControllersRef = useRef<Map<string, AbortController>>(new Map());
  const lastRetryRef = useRef<RetryContext | null>(null);
  const activeMessagesRef = useRef<ChatMessage[]>(activeMessages);
  const incognitoMessagesRef = useRef<ChatMessage[]>(incognitoMessages);
  const transientUserLocationRef = useRef<UserLocationPoint | null>(null);

  useMobileViewport();

  useEffect(() => {
    const handleMapsQuotaExceeded = () => {
      setMapsQuotaExceededBanner(true);
    };
    window.addEventListener('gmp-quota-exceeded', handleMapsQuotaExceeded);
    return () => window.removeEventListener('gmp-quota-exceeded', handleMapsQuotaExceeded);
  }, []);

  useEffect(() => {
    activeMessagesRef.current = activeMessages;
  }, [activeMessages]);

  useEffect(() => {
    incognitoMessagesRef.current = incognitoMessages;
  }, [incognitoMessages]);

  const navigateRoute = useCallback((route: AppRoute, replace = false) => {
    if (typeof window === 'undefined') return;
    if (window.location.pathname !== route) {
      if (replace) {
        window.history.replaceState({}, '', route);
      } else {
        window.history.pushState({}, '', route);
      }
    }
  }, []);

  // Synchronize browser URL route (/login, /chat, /settings, /account, /admin)
  useEffect(() => {
    if (!authReady) return;

    const applyPath = (pathname: string) => {
      const route = resolveRouteFromPathname(pathname);
      if (!currentUser) {
        setSettingsModal((prev) => ({ ...prev, open: false }));
        setAdminModalOpen(false);
        setAccessDenied(false);
        setIsAdminRoute(route === '/admin');
        if (route !== '/admin') {
          navigateRoute('/login', true);
        }
        return;
      }

      if (pathname === '/' || route === '/login') {
        setIsAdminRoute(false);
        setAccessDenied(false);
        navigateRoute('/chat', true);
      } else if (route === '/settings') {
        setIsAdminRoute(false);
        setAccessDenied(false);
        setSettingsModal({ open: true, tab: 'general' });
      } else if (route === '/account') {
        setIsAdminRoute(false);
        setAccessDenied(false);
        setSettingsModal({ open: true, tab: 'account' });
      } else if (route === '/admin') {
        setIsAdminRoute(true);
        if (!adminAuthChecked) {
          return;
        }
        if (isAdmin) {
          setAccessDenied(false);
          setAdminModalOpen(true);
        } else {
          setAdminModalOpen(false);
          setAccessDenied(true);
          // Explicitly verify against backend so unauthorized direct route attempts are audited & rejected server-side
          void verifyAdminAccessOnServer();
        }
      } else {
        setIsAdminRoute(false);
        setAccessDenied(false);
      }
    };

    applyPath(window.location.pathname);

    const handlePopState = () => {
      applyPath(window.location.pathname);
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [authReady, currentUser, isAdmin, adminAuthChecked, navigateRoute]);

  // Listen to Firebase Auth state changes
  useEffect(() => {
    let activeAuthSequence = 0;

    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      const seq = ++activeAuthSequence;
      setCurrentUser(user);
      if (!user) {
        ttsController.stop();
        setUserProfile(null);
        setNeedsDisplayNameModal(false);
        setOnboardingNameInput('');
        setOnboardingNameError(null);
        setSettings((prev) => {
          const next = { ...prev, displayName: '' };
          saveUserSettings(next);
          return next;
        });
        setEmailVerified(false);
        setIsAdmin(false);
        setAdminAuthChecked(true);
        setAccessDenied(false);
        setAdminModalOpen(false);
        setConversations([]);
        setActiveMessages([]);
        setConversationMessagesCache({});
        setIncognitoMessages([]);
        setIsIncognitoMode(false);
        setStreamingMessage(null);
        setComposerAttachments([]);
        setSessionMessageMaps({});
        setSessionMessageLinkSources({});
        setSessionLocationPrompts({});
        transientUserLocationRef.current = null;
        setUserMemories([]);
        setMemoryEnabled(true);
        setPendingMemorySuggestions([]);
        setMemoryNotice(null);
        setAuthReady(true);
        return;
      }

      setEmailVerified(Boolean(user.emailVerified));
      // Never trust client-side roles; default strictly to USER until verified by backend
      setIsAdmin(false);
      setAdminAuthChecked(false);
      setAccessDenied(false);

      try {
        const { profile, needsDisplayNamePrompt } = await ensureUserProfile(user, {
          preferredDisplayName: preferredNameRef.current,
          initialTheme: theme,
          initialEnterToSend: settings.enterToSend,
        });
        if (seq !== activeAuthSequence) return;
        preferredNameRef.current = undefined;
        setUserProfile(profile);
        setMemoryEnabled(profile.memoryEnabled !== false);
        const hydratedSettings: UserSettings = {
          displayName: profile.displayName,
          enterToSend: profile.enterToSend,
          memoryEnabled: profile.memoryEnabled !== false,
          ttsEnabled: profile.ttsEnabled !== false,
          ttsAutoDetectLanguage: profile.ttsAutoDetectLanguage !== false,
          ttsDefaultVoice: profile.ttsDefaultVoice,
          ttsSpeed: profile.ttsSpeed,
          ttsPitch: profile.ttsPitch,
          ttsModelVoices: profile.ttsModelVoices,
          preferredModelProfile: profile.preferredModelProfile,
        };
        setSettings(hydratedSettings);
        saveUserSettings(hydratedSettings);
        if (profile.theme) {
          setTheme(profile.theme);
        }
        setNeedsDisplayNameModal(needsDisplayNamePrompt);
        setOnboardingNameInput('');
        setOnboardingNameError(null);
      } catch (err) {
        console.error('Error initializing user profile:', err);
        const fallbackName = (
          preferredNameRef.current?.trim() ||
          user.displayName?.trim() ||
          ''
        ).slice(0, 80);
        preferredNameRef.current = undefined;
        if (fallbackName) {
          setSettings((prev) => {
            const next = { ...prev, displayName: fallbackName };
            saveUserSettings(next);
            return next;
          });
        }
      }

      // Restore the user's last active conversation ID
      const restoredConvId = loadActiveConversationId(user.uid);
      if (restoredConvId) {
        setActiveConversationId(restoredConvId);
      }

      setAuthReady(true);

      // Authoritative backend token & exclusive admin verification
      let sessionInfo = await verifyServerSession(false);
      if (!sessionInfo && seq === activeAuthSequence) {
        sessionInfo = await verifyServerSession(true);
      }
      if (seq !== activeAuthSequence) return;

      const serverAuthorizedAdmin = Boolean(
        sessionInfo && sessionInfo.isAdmin === true && sessionInfo.role === 'ADMIN'
      );
      setIsAdmin(serverAuthorizedAdmin);
      setAdminAuthChecked(true);
    });

    return () => {
      activeAuthSequence += 1;
      unsubscribe();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Subscribe to the authenticated user's conversations in Firestore
  useEffect(() => {
    if (!authReady || !currentUser || !userProfile) return;

    const unsubscribe = subscribeToUserConversations(
      currentUser.uid,
      conversationLimit,
      (loadedConversations) => {
        setConversations(loadedConversations);
        setActiveConversationId((prevId) => {
          const candidateId = prevId || loadActiveConversationId(currentUser.uid);
          if (candidateId && loadedConversations.some((c) => c.id === candidateId)) {
            return candidateId;
          }
          return prevId && loadedConversations.some((c) => c.id === prevId) ? prevId : null;
        });
      }
    );

    return () => unsubscribe();
  }, [authReady, currentUser, userProfile, conversationLimit]);

  // Subscribe to the authenticated user's persistent cross-chat personal memories in Firestore
  useEffect(() => {
    if (!authReady || !currentUser || !userProfile) return;

    const unsubscribe = subscribeToUserMemories(currentUser.uid, (loadedMemories) => {
      setUserMemories(loadedMemories);
    });

    return () => unsubscribe();
  }, [authReady, currentUser, userProfile]);

  const showTransientMemoryNotice = useCallback((message: string) => {
    if (memoryNoticeTimerRef.current) {
      clearTimeout(memoryNoticeTimerRef.current);
    }
    setMemoryNotice(message);
    memoryNoticeTimerRef.current = setTimeout(() => {
      setMemoryNotice(null);
      memoryNoticeTimerRef.current = null;
    }, 8000);
  }, []);

  const handleMemoryTurnEvent = useCallback(
    (ev: MemoryTurnEvent) => {
      if (ev.clearedAll) {
        showTransientMemoryNotice('Personal memory cleared.');
      } else if (ev.deleted.length > 0) {
        showTransientMemoryNotice(
          ev.deleted.length === 1
            ? `Forgotten from memory: "${ev.deleted[0].memoryContent}"`
            : `Removed ${ev.deleted.length} items from personal memory.`
        );
      } else if (ev.updated.length > 0) {
        showTransientMemoryNotice(
          `Memory updated: "${ev.updated[0].memoryContent}"`
        );
      } else if (ev.saved.length > 0) {
        showTransientMemoryNotice(
          ev.saved.length === 1
            ? `Saved to memory: "${ev.saved[0].memoryContent}"`
            : `Saved ${ev.saved.length} items to personal memory.`
        );
      }

      if (ev.suggestions.length > 0) {
        setPendingMemorySuggestions(ev.suggestions.slice(0, 2));
      }
    },
    [showTransientMemoryNotice]
  );

  // Subscribe to messages and attachments for the active saved conversation
  useEffect(() => {
    if (!authReady || !currentUser || !activeConversationId || isIncognitoMode) {
      if (!isIncognitoMode) {
        setActiveMessages([]);
        setFirestoreMessageAttachments({});
      }
      return;
    }

    const convId = activeConversationId;
    const unsubscribeMessages = subscribeToConversationMessages(
      currentUser.uid,
      convId,
      (messages) => {
        setActiveMessages(messages);
        setConversationMessagesCache((prev) => ({
          ...prev,
          [convId]: messages,
        }));
      }
    );

    const unsubscribeAttachments = subscribeToConversationAttachments(
      currentUser.uid,
      convId,
      (attachmentsByMessage) => {
        setFirestoreMessageAttachments(attachmentsByMessage);
      }
    );

    return () => {
      unsubscribeMessages();
      unsubscribeAttachments();
    };
  }, [authReady, currentUser, activeConversationId, isIncognitoMode]);

  useEffect(() => {
    if (!authReady || isIncognitoMode) return;
    saveActiveConversationId(activeConversationId, currentUser?.uid);
  }, [activeConversationId, authReady, currentUser?.uid, isIncognitoMode]);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
      if (memoryNoticeTimerRef.current) {
        clearTimeout(memoryNoticeTimerRef.current);
      }
    };
  }, []);

  const stopActiveGeneration = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
  }, []);

  const purgeIncognitoSession = useCallback(() => {
    ttsController.stop();
    stopActiveGeneration();
    setIsGenerating(false);
    setStreamingMessage(null);
    setError(null);
    lastRetryRef.current = null;
    if (incognitoConversationId) {
      void cleanupServerAttachments(incognitoConversationId);
    }
    setIncognitoMessages([]);
    setComposerAttachments([]);
    chatInputRef.current?.clear();
    setIsIncognitoMode(false);
    setIncognitoConversationId(`incognito_${createId()}`);
  }, [incognitoConversationId, stopActiveGeneration]);

  const requestExitIncognitoIfNeeded = useCallback(
    (onProceed: () => void) => {
      if (!isIncognitoMode) {
        onProceed();
        return;
      }
      const hasUnsavedIncognitoData =
        incognitoMessagesRef.current.length > 0 ||
        Boolean(chatInputRef.current?.hasDraft()) ||
        composerAttachments.length > 0;

      if (hasUnsavedIncognitoData) {
        setPendingIncognitoExitAction(() => () => {
          purgeIncognitoSession();
          onProceed();
        });
      } else {
        purgeIncognitoSession();
        onProceed();
      }
    },
    [composerAttachments.length, isIncognitoMode, purgeIncognitoSession]
  );

  const performNewChat = useCallback(() => {
    ttsController.stop();
    stopActiveGeneration();
    setIsGenerating(false);
    setStreamingMessage(null);
    setError(null);
    lastRetryRef.current = null;
    setActiveConversationId(null);
    setActiveMessages([]);
    chatInputRef.current?.clear();
    setComposerAttachments([]);
    navigateRoute('/chat');
  }, [navigateRoute, stopActiveGeneration]);

  const handleNewChat = useCallback(() => {
    if (isIncognitoMode) {
      requestExitIncognitoIfNeeded(() => {
        performNewChat();
      });
      return;
    }
    performNewChat();
  }, [isIncognitoMode, performNewChat, requestExitIncognitoIfNeeded]);

  const handleStartOrToggleIncognito = useCallback(() => {
    if (isIncognitoMode) {
      // Exiting incognito mode back to standard new chat
      requestExitIncognitoIfNeeded(() => {
        performNewChat();
      });
      return;
    }
    // Entering fresh incognito mode
    ttsController.stop();
    stopActiveGeneration();
    setIsGenerating(false);
    setStreamingMessage(null);
    setError(null);
    lastRetryRef.current = null;
    setIncognitoConversationId(`incognito_${createId()}`);
    setIncognitoMessages([]);
    setComposerAttachments([]);
    chatInputRef.current?.clear();
    setIsIncognitoMode(true);
    navigateRoute('/chat');
  }, [
    isIncognitoMode,
    navigateRoute,
    performNewChat,
    requestExitIncognitoIfNeeded,
    stopActiveGeneration,
  ]);

  // Global keyboard shortcuts
  useEffect(() => {
    if (!currentUser) return;
    const handleGlobalKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        handleNewChat();
      } else if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'b') {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag !== 'INPUT' && tag !== 'TEXTAREA') {
          e.preventDefault();
          setIsSidebarCollapsed((prev) => !prev);
        }
      }
    };
    window.addEventListener('keydown', handleGlobalKey);
    return () => window.removeEventListener('keydown', handleGlobalKey);
  }, [currentUser, handleNewChat]);

  const activeConversationMeta = useMemo(
    () =>
      isIncognitoMode
        ? null
        : conversations.find((c) => c.id === activeConversationId) ?? null,
    [conversations, activeConversationId, isIncognitoMode]
  );

  const effectiveSourceMessages = isIncognitoMode ? incognitoMessages : activeMessages;

  // Merge messages with attachments, interactive maps, link source citations, location prompts, and streaming state
  const displayedMessages = useMemo(() => {
    const mergedList = effectiveSourceMessages.map((m) => {
      const mergedAttachments =
        sessionMessageAttachments[m.id] ||
        (!isIncognitoMode ? firestoreMessageAttachments[m.id] : undefined);
      const mergedMapData = sessionMessageMaps[m.id] ?? m.mapData;
      const mergedLinkSources = sessionMessageLinkSources[m.id] ?? m.linkSources;
      const mergedLocationPrompt = sessionLocationPrompts[m.id] ?? m.locationPrompt;

      if (
        !mergedAttachments &&
        !mergedMapData &&
        !mergedLinkSources &&
        !mergedLocationPrompt
      ) {
        return m;
      }

      return {
        ...m,
        ...(mergedAttachments
          ? {
              attachments: mergedAttachments,
              attachmentIds: mergedAttachments.map((a) => a.attachmentId),
            }
          : {}),
        ...(mergedMapData ? { mapData: mergedMapData } : {}),
        ...(mergedLinkSources ? { linkSources: mergedLinkSources } : {}),
        ...(mergedLocationPrompt ? { locationPrompt: mergedLocationPrompt } : {}),
      };
    });

    if (!streamingMessage) return mergedList;
    const existingIndex = mergedList.findIndex((m) => m.id === streamingMessage.id);
    if (existingIndex !== -1) {
      return mergedList.map((m) => (m.id === streamingMessage.id ? streamingMessage : m));
    }
    return [...mergedList, streamingMessage];
  }, [
    effectiveSourceMessages,
    streamingMessage,
    sessionMessageAttachments,
    firestoreMessageAttachments,
    sessionMessageMaps,
    sessionMessageLinkSources,
    sessionLocationPrompts,
    isIncognitoMode,
  ]);

  const getMessageAttachmentIds = useCallback(
    (messageId: string): string[] | undefined => {
      const list =
        sessionMessageAttachments[messageId] ||
        (!isIncognitoMode ? firestoreMessageAttachments[messageId] : undefined);
      if (!list || list.length === 0) return undefined;
      return list.map((a) => a.attachmentId);
    },
    [sessionMessageAttachments, firestoreMessageAttachments, isIncognitoMode]
  );

  // Handle selecting, capturing, or retrying files (Images, Videos, Documents)
  const processSingleFileAttachment = useCallback(
    async (file: File, initialPreviewUrl?: string, existingLocalId?: string) => {
      const localId = existingLocalId || createId();
      const category = inferClientAttachmentCategory(file);
      let previewUrl = initialPreviewUrl;

      if (!previewUrl && (category === 'image' || file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf'))) {
        try {
          previewUrl = URL.createObjectURL(file);
        } catch {
          // Ignore object URL errors in non-browser test environments
        }
      }

      const uploadController = new AbortController();
      uploadAbortControllersRef.current.set(localId, uploadController);

      const initialItem: ComposerAttachment = {
        localId,
        fileName: file.name,
        fileType: file.type || (file.name.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'application/octet-stream'),
        category,
        fileSize: file.size,
        previewUrl,
        uploadProgress: 5,
        stageLabel: 'Preparing attachment',
        status: 'uploading',
        file,
        retryable: true,
      };

      // Render attachment card synchronously in the message composer before any async work begins
      setComposerAttachments((prev) => {
        if (existingLocalId && prev.some((item) => item.localId === existingLocalId)) {
          return prev.map((item) => (item.localId === existingLocalId ? initialItem : item));
        }
        return [...prev, initialItem];
      });

      // Yield a microtask so React paints the instant attachment card immediately (< 16ms) before background upload starts
      await new Promise<void>((resolve) => setTimeout(resolve, 0));

      try {
        let videoDurationSec: number | undefined;
        let extractedFrames:
          | Array<{ timestampSec: number; mimeType: string; base64Data: string }>
          | undefined;

        if (category === 'video') {
          const videoMeta = await extractVideoMetadataAndFrames(file);
          videoDurationSec = videoMeta.durationSec;
          extractedFrames = videoMeta.extractedFrames;
          if (videoMeta.thumbnailDataUrl) {
            previewUrl = videoMeta.thumbnailDataUrl;
          }
          if (videoDurationSec > 180) {
            throw new AIServiceError(
              'VALIDATION',
              `Video duration (${Math.round(videoDurationSec)}s) exceeds the 3-minute limit.`,
              false
            );
          }
          setComposerAttachments((prev) =>
            prev.map((item) =>
              item.localId === localId
                ? {
                    ...item,
                    previewUrl,
                    videoDurationSec,
                    uploadProgress: 18,
                    stageLabel: 'Uploading',
                  }
                : item
            )
          );
        }

        const effectiveConvId = isIncognitoMode
          ? incognitoConversationId
          : activeConversationId;

        const uploaded = await uploadMultimodalAttachment({
          file,
          conversationId: effectiveConvId,
          videoDurationSec,
          extractedFrames,
          signal: uploadController.signal,
          onProgress: (pct, stageLabel) => {
            setComposerAttachments((prev) =>
              prev.map((item) =>
                item.localId === localId
                  ? {
                      ...item,
                      uploadProgress: pct,
                      stageLabel: stageLabel || item.stageLabel,
                    }
                  : item
              )
            );
          },
        });

        setComposerAttachments((prev) =>
          prev.map((item) =>
            item.localId === localId
              ? {
                  ...item,
                  attachmentId: uploaded.attachmentId,
                  fileName: uploaded.fileName,
                  fileType: uploaded.fileType,
                  category: uploaded.category,
                  fileSize: uploaded.fileSize,
                  storageRef: uploaded.storageRef,
                  summaryPreview: uploaded.summaryPreview,
                  previewUrl,
                  videoDurationSec,
                  uploadProgress: 100,
                  stageLabel: 'Ready to send',
                  status: 'ready',
                  errorMessage: undefined,
                }
              : item
          )
        );
      } catch (err) {
        if (uploadController.signal.aborted) {
          return;
        }
        const message =
          err instanceof Error ? err.message : 'Document processing failed. Retry.';
        const retryable = err instanceof AIServiceError ? err.retryable : true;
        setComposerAttachments((prev) =>
          prev.map((item) =>
            item.localId === localId
              ? {
                  ...item,
                  status: 'error',
                  errorMessage: message,
                  stageLabel: 'Failed — Retry',
                  uploadProgress: 0,
                  retryable,
                }
              : item
          )
        );
      } finally {
        uploadAbortControllersRef.current.delete(localId);
      }
    },
    [activeConversationId, incognitoConversationId, isIncognitoMode]
  );

  const handleSelectFiles = useCallback(
    (files: FileList | File[]) => {
      const list = Array.from(files).slice(0, 8);
      for (const file of list) {
        // Prevent duplicate concurrent uploads if the exact same file is already attached in composer
        const alreadyAttached = composerAttachments.some(
          (att) =>
            att.fileName === file.name &&
            att.fileSize === file.size &&
            (att.status === 'uploading' || att.status === 'ready')
        );
        if (alreadyAttached) continue;
        void processSingleFileAttachment(file);
      }
    },
    [composerAttachments, processSingleFileAttachment]
  );

  const handleRetryAttachment = useCallback(
    (localId: string) => {
      const target = composerAttachments.find((a) => a.localId === localId);
      if (!target || !target.file || target.status === 'uploading') return;
      void processSingleFileAttachment(target.file, target.previewUrl, target.localId);
    },
    [composerAttachments, processSingleFileAttachment]
  );

  const handleRemoveAttachment = useCallback((localId: string) => {
    const activeController = uploadAbortControllersRef.current.get(localId);
    if (activeController) {
      activeController.abort();
      uploadAbortControllersRef.current.delete(localId);
    }
    setComposerAttachments((prev) => {
      const target = prev.find((a) => a.localId === localId);
      if (target?.attachmentId) {
        void deleteServerAttachment(target.attachmentId);
      }
      if (target?.previewUrl && target.previewUrl.startsWith('blob:')) {
        URL.revokeObjectURL(target.previewUrl);
      }
      return prev.filter((a) => a.localId !== localId);
    });
  }, []);

  const runAssistantStream = useCallback(
    async ({
      conversationId,
      assistantMessageId,
      assistantOrder,
      historyForApi,
      mode,
      detectedLanguage,
      existingAssistantContent = '',
      originalUserDraft,
      isIncognito = false,
      userLocation,
    }: RetryContext) => {
      if (!currentUser) return;
      stopActiveGeneration();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      const effectiveLocation = userLocation ?? transientUserLocationRef.current ?? null;

      lastRetryRef.current = {
        conversationId,
        assistantMessageId,
        assistantOrder,
        historyForApi,
        mode,
        detectedLanguage,
        existingAssistantContent,
        originalUserDraft,
        isIncognito,
        userLocation: effectiveLocation,
      };

      setError(null);
      setIsGenerating(true);

      let accumulated = existingAssistantContent;
      let receivedAnyChunk = false;
      let streamStatusMessage: string | undefined;
      let streamMapData: MapDataPayload | undefined;
      let streamLinkSources: LinkSourceItem[] | undefined;
      let streamLocationPrompt: LocationPermissionPrompt | undefined;
      let streamFlushRaf: number | null = null;

      const cancelStreamFlush = () => {
        if (streamFlushRaf !== null) {
          cancelAnimationFrame(streamFlushRaf);
          streamFlushRaf = null;
        }
      };

      const buildStreamMessageState = (): ChatMessage => ({
        id: assistantMessageId,
        role: 'assistant',
        content: accumulated,
        createdAt: assistantOrder,
        feedback: null,
        isStreaming: true,
        isStopped: false,
        statusMessage: streamStatusMessage,
        mapData: streamMapData,
        linkSources: streamLinkSources,
        locationPrompt: streamLocationPrompt,
      });

      const flushStreamingMessage = () => {
        streamFlushRaf = null;
        setStreamingMessage(buildStreamMessageState());
      };

      setStreamingMessage(buildStreamMessageState());

      try {
        const result = await streamChatResponse({
          messages: historyForApi,
          mode,
          conversationId,
          detectedLanguage,
          isIncognito,
          userLocation: effectiveLocation ?? undefined,
          signal: controller.signal,
          onMemoryEvent: handleMemoryTurnEvent,
          onStatus: (message) => {
            streamStatusMessage = message;
            if (streamFlushRaf === null) {
              streamFlushRaf = requestAnimationFrame(flushStreamingMessage);
            }
          },
          onLinkSources: (sources) => {
            streamLinkSources = sources;
            setSessionMessageLinkSources((prev) => ({
              ...prev,
              [assistantMessageId]: sources,
            }));
            if (streamFlushRaf === null) {
              streamFlushRaf = requestAnimationFrame(flushStreamingMessage);
            }
          },
          onMapData: (mapData) => {
            streamMapData = mapData;
            setSessionMessageMaps((prev) => ({
              ...prev,
              [assistantMessageId]: mapData,
            }));
            if (streamFlushRaf === null) {
              streamFlushRaf = requestAnimationFrame(flushStreamingMessage);
            }
          },
          onLocationRequired: (prompt) => {
            streamLocationPrompt = prompt;
            setSessionLocationPrompts((prev) => ({
              ...prev,
              [assistantMessageId]: prompt,
            }));
            if (streamFlushRaf === null) {
              streamFlushRaf = requestAnimationFrame(flushStreamingMessage);
            }
          },
          onDelta: (chunk) => {
            receivedAnyChunk = true;
            accumulated += chunk;
            if (streamFlushRaf === null) {
              streamFlushRaf = requestAnimationFrame(flushStreamingMessage);
            }
          },
        });

        cancelStreamFlush();

        const wasAborted = controller.signal.aborted;
        const hasInteractiveExtras = Boolean(
          streamMapData || streamLocationPrompt || (streamLinkSources && streamLinkSources.length > 0)
        );
        const finalContent =
          accumulated.trim() ||
          (streamLocationPrompt ? streamLocationPrompt.reason : '');

        const effectiveModelName =
          settings.preferredModelProfile || result.model || 'gemini-3.5-flash-lite';

        if (isIncognito) {
          // Ephemeral Incognito session: update in-memory incognitoMessages ONLY, never write to Firestore
          if (finalContent || hasInteractiveExtras) {
            setIncognitoMessages((prev) => {
              const existingIdx = prev.findIndex((m) => m.id === assistantMessageId);
              const nextMsg: ChatMessage = {
                id: assistantMessageId,
                role: 'assistant',
                content: finalContent,
                createdAt: assistantOrder,
                feedback: null,
                model: effectiveModelName,
                isStreaming: false,
                isStopped: wasAborted,
                mapData: streamMapData,
                linkSources: streamLinkSources,
                locationPrompt: streamLocationPrompt,
              };
              if (existingIdx !== -1) {
                return prev.map((m) => (m.id === assistantMessageId ? nextMsg : m));
              }
              return [...prev, nextMsg];
            });
          }
          setStreamingMessage(null);
        } else {
          // Persist assistant response to Firestore only if non-empty content exists (raw coordinates never persisted)
          if (finalContent) {
            if (mode === 'continue' && existingAssistantContent) {
              await updateFirestoreMessageContent(
                conversationId,
                assistantMessageId,
                finalContent
              );
            } else {
              await saveFirestoreMessage({
                uid: currentUser.uid,
                conversationId,
                messageId: assistantMessageId,
                role: 'assistant',
                content: finalContent,
                createdAtOrder: assistantOrder,
                model: effectiveModelName,
                newMessageCount: historyForApi.length + 1,
              });
            }
          }

          setStreamingMessage(
            wasAborted && (finalContent || hasInteractiveExtras)
              ? {
                  id: assistantMessageId,
                  role: 'assistant',
                  content: finalContent,
                  createdAt: assistantOrder,
                  feedback: null,
                  isStreaming: false,
                  isStopped: true,
                  mapData: streamMapData,
                  linkSources: streamLinkSources,
                  locationPrompt: streamLocationPrompt,
                }
              : null
          );
        }

        if (!wasAborted) {
          lastRetryRef.current = null;
        }
      } catch (err) {
        cancelStreamFlush();
        const serviceErr =
          err instanceof AIServiceError
            ? err
            : new AIServiceError(
                'UNKNOWN',
                'The AI service encountered an unexpected error. Please retry your request.',
                true
              );

        setError({
          code: serviceErr.code,
          message: serviceErr.message,
          retryable: serviceErr.retryable,
        });

        // If partial content was already received before stream interruption, keep it visible
        if (receivedAnyChunk && accumulated.trim()) {
          if (isIncognito) {
            setIncognitoMessages((prev) => [
              ...prev.filter((m) => m.id !== assistantMessageId),
              {
                id: assistantMessageId,
                role: 'assistant',
                content: accumulated.trim(),
                createdAt: assistantOrder,
                feedback: null,
                isStreaming: false,
                isStopped: true,
                mapData: streamMapData,
                linkSources: streamLinkSources,
                locationPrompt: streamLocationPrompt,
              },
            ]);
            setStreamingMessage(null);
          } else {
            setStreamingMessage({
              id: assistantMessageId,
              role: 'assistant',
              content: accumulated.trim(),
              createdAt: assistantOrder,
              feedback: null,
              isStreaming: false,
              isStopped: true,
              mapData: streamMapData,
              linkSources: streamLinkSources,
              locationPrompt: streamLocationPrompt,
            });
          }
        } else {
          setStreamingMessage(null);
        }
      } finally {
        cancelStreamFlush();
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
        setIsGenerating(false);
      }
    },
    [currentUser, handleMemoryTurnEvent, settings.preferredModelProfile, stopActiveGeneration]
  );

  const handleSendMessage = useCallback(
    async (
      rawText: string,
      detectedLanguage?: string | null,
      locationOverride?: UserLocationPoint | null
    ) => {
      const trimmed = rawText.trim();
      const readyAttachments = composerAttachments.filter(
        (a) => a.status === 'ready' && Boolean(a.attachmentId)
      );

      if ((!trimmed && readyAttachments.length === 0) || isGenerating || !currentUser) {
        return;
      }

      const now = Date.now();
      const userMessageId = createId();
      const assistantMessageId = createId();

      // Format stored user message content (includes attachment badge header if files were attached)
      const attachmentNamesLabel =
        readyAttachments.length > 0
          ? `[Attached: ${readyAttachments.map((a) => a.fileName).join(', ')}]`
          : '';
      const storedUserContent =
        attachmentNamesLabel && trimmed
          ? `${attachmentNamesLabel}\n\n${trimmed}`
          : attachmentNamesLabel
          ? `${attachmentNamesLabel}\n\nPlease analyze the attached file(s).`
          : trimmed;

      const messageAttachmentSummaries: MessageAttachmentSummary[] = readyAttachments.map(
        (a) => ({
          attachmentId: a.attachmentId!,
          fileName: a.fileName,
          fileType: a.fileType,
          category: a.category,
          fileSize: a.fileSize,
          storageRef: a.storageRef || `private://${currentUser.uid}/${a.attachmentId}`,
          processingStatus: 'ready',
          summaryPreview: a.summaryPreview || '',
          previewUrl: a.previewUrl,
          videoDurationSec: a.videoDurationSec,
          createdAt: now,
        })
      );

      if (messageAttachmentSummaries.length > 0) {
        setSessionMessageAttachments((prev) => ({
          ...prev,
          [userMessageId]: messageAttachmentSummaries,
        }));
      }

      chatInputRef.current?.clear();
      setComposerAttachments([]);

      const attachmentIds = messageAttachmentSummaries.map((a) => a.attachmentId);

      // INCOGNITO MODE PATH (Strict in-memory session; zero Firestore persistence)
      if (isIncognitoMode) {
        const priorIncognito = incognitoMessagesRef.current;
        const userMessageObj: ChatMessage = {
          id: userMessageId,
          role: 'user',
          content: storedUserContent,
          createdAt: now,
          feedback: null,
          model: 'user',
          attachments: messageAttachmentSummaries,
          attachmentIds,
        };

        setIncognitoMessages((prev) => [...prev, userMessageObj]);

        const historyForApi: ApiChatMessage[] = [
          ...priorIncognito
            .filter((m) => m.content.trim().length > 0)
            .map((m) => ({
              role: m.role,
              content: m.content,
              attachmentIds: getMessageAttachmentIds(m.id) || m.attachmentIds,
            })),
          {
            role: 'user',
            content: trimmed || 'Please analyze the attached file(s).',
            attachmentIds: attachmentIds.length > 0 ? attachmentIds : undefined,
          },
        ];

        await runAssistantStream({
          conversationId: incognitoConversationId,
          assistantMessageId,
          assistantOrder: now + 1,
          historyForApi,
          mode: 'default',
          detectedLanguage,
          originalUserDraft: trimmed,
          isIncognito: true,
          userLocation: locationOverride,
        });
        return;
      }

      // STANDARD SAVED CONVERSATION PATH (Persisted in Cloud Firestore)
      let targetConversationId = activeConversationId;
      const priorMessages = activeConversationId ? activeMessagesRef.current : [];
      let shouldGenerateTitle = false;

      const fallbackPromptText =
        trimmed ||
        `Analyze ${readyAttachments.map((a) => a.fileName).join(', ')}`;

      if (!targetConversationId || !conversations.some((c) => c.id === targetConversationId)) {
        targetConversationId = createId();
        const quickTitle = deriveQuickTitle(fallbackPromptText);
        shouldGenerateTitle = true;

        await createFirestoreConversation(
          currentUser.uid,
          targetConversationId,
          quickTitle
        );
        setActiveConversationId(targetConversationId);
      } else if (priorMessages.length === 0) {
        shouldGenerateTitle = true;
      }

      // Save user message to Firestore first
      await saveFirestoreMessage({
        uid: currentUser.uid,
        conversationId: targetConversationId,
        messageId: userMessageId,
        role: 'user',
        content: storedUserContent,
        createdAtOrder: now,
        model: 'user',
        newMessageCount: priorMessages.length + 1,
      });

      // Persist attachment metadata records to /conversations/{conversationId}/attachments/{attachmentId}
      for (const att of messageAttachmentSummaries) {
        void saveFirestoreAttachmentMetadata({
          uid: currentUser.uid,
          conversationId: targetConversationId,
          messageId: userMessageId,
          attachmentId: att.attachmentId,
          fileName: att.fileName,
          fileType: att.fileType,
          category: att.category,
          fileSize: att.fileSize,
          storageRef: att.storageRef,
          processingStatus: 'ready',
          summaryPreview: att.summaryPreview,
        });
      }

      const historyForApi: ApiChatMessage[] = [
        ...priorMessages
          .filter((m) => m.content.trim().length > 0)
          .map((m) => ({
            role: m.role,
            content: m.content,
            attachmentIds: getMessageAttachmentIds(m.id),
          })),
        {
          role: 'user',
          content: trimmed || 'Please analyze the attached file(s).',
          attachmentIds: attachmentIds.length > 0 ? attachmentIds : undefined,
        },
      ];

      if (shouldGenerateTitle) {
        const convIdForTitle = targetConversationId;
        void requestConversationTitle(fallbackPromptText).then((generatedTitle) => {
          if (!generatedTitle) return;
          void updateFirestoreConversationTitle(convIdForTitle, generatedTitle, true);
        });
      }

      await runAssistantStream({
        conversationId: targetConversationId,
        assistantMessageId,
        assistantOrder: now + 1,
        historyForApi,
        mode: 'default',
        detectedLanguage,
        originalUserDraft: trimmed,
        isIncognito: false,
        userLocation: locationOverride,
      });
    },
    [
      activeConversationId,
      composerAttachments,
      conversations,
      currentUser,
      getMessageAttachmentIds,
      incognitoConversationId,
      isGenerating,
      isIncognitoMode,
      runAssistantStream,
    ]
  );

  const handleEditResend = useCallback(
    async (messageId: string, newContent: string) => {
      if (!currentUser || isGenerating) return;

      if (isIncognitoMode) {
        const currentList = incognitoMessagesRef.current;
        const idx = currentList.findIndex((m) => m.id === messageId);
        if (idx === -1) return;

        const priorMessages = currentList.slice(0, idx);
        const updatedUserMsg: ChatMessage = {
          ...currentList[idx],
          content: newContent,
        };
        setIncognitoMessages([...priorMessages, updatedUserMsg]);

        const historyForApi: ApiChatMessage[] = [
          ...priorMessages
            .filter((m) => m.content.trim().length > 0)
            .map((m) => ({
              role: m.role,
              content: m.content,
              attachmentIds: getMessageAttachmentIds(m.id) || m.attachmentIds,
            })),
          {
            role: 'user',
            content: newContent,
            attachmentIds: getMessageAttachmentIds(messageId) || updatedUserMsg.attachmentIds,
          },
        ];

        await runAssistantStream({
          conversationId: incognitoConversationId,
          assistantMessageId: createId(),
          assistantOrder: Date.now() + 1,
          historyForApi,
          mode: 'default',
          isIncognito: true,
        });
        return;
      }

      if (!activeConversationId) return;
      const currentList = activeMessagesRef.current;
      const idx = currentList.findIndex((m) => m.id === messageId);
      if (idx === -1) return;

      const priorMessages = currentList.slice(0, idx);
      const trailingIdsToDelete = currentList.slice(idx + 1).map((m) => m.id);

      await updateFirestoreMessageContent(activeConversationId, messageId, newContent);
      if (trailingIdsToDelete.length > 0) {
        await deleteFirestoreMessagesByIds(activeConversationId, trailingIdsToDelete);
      }

      const historyForApi: ApiChatMessage[] = [
        ...priorMessages
          .filter((m) => m.content.trim().length > 0)
          .map((m) => ({
            role: m.role,
            content: m.content,
            attachmentIds: getMessageAttachmentIds(m.id),
          })),
        {
          role: 'user',
          content: newContent,
          attachmentIds: getMessageAttachmentIds(messageId),
        },
      ];

      const assistantMessageId = createId();
      const assistantOrder = Date.now() + 1;

      await runAssistantStream({
        conversationId: activeConversationId,
        assistantMessageId,
        assistantOrder,
        historyForApi,
        mode: 'default',
        isIncognito: false,
      });
    },
    [
      activeConversationId,
      currentUser,
      getMessageAttachmentIds,
      incognitoConversationId,
      isGenerating,
      isIncognitoMode,
      runAssistantStream,
    ]
  );

  const handleRegenerate = useCallback(
    async (assistantMessageId: string) => {
      if (!currentUser || isGenerating) return;

      if (isIncognitoMode) {
        const currentList = incognitoMessagesRef.current;
        const idx = currentList.findIndex((m) => m.id === assistantMessageId);
        if (idx === -1) return;

        const priorMessages = currentList.slice(0, idx);
        const historyForApi: ApiChatMessage[] = priorMessages
          .filter((m) => m.content.trim().length > 0)
          .map((m) => ({
            role: m.role,
            content: m.content,
            attachmentIds: getMessageAttachmentIds(m.id) || m.attachmentIds,
          }));
        if (historyForApi.length === 0) return;

        setIncognitoMessages(priorMessages);

        await runAssistantStream({
          conversationId: incognitoConversationId,
          assistantMessageId: createId(),
          assistantOrder: Date.now(),
          historyForApi,
          mode: 'default',
          isIncognito: true,
        });
        return;
      }

      if (!activeConversationId) return;
      const currentList = activeMessagesRef.current;
      const idx = currentList.findIndex((m) => m.id === assistantMessageId);
      if (idx === -1) return;

      const priorMessages = currentList.slice(0, idx);
      const idsToDelete = currentList.slice(idx).map((m) => m.id);

      const historyForApi: ApiChatMessage[] = priorMessages
        .filter((m) => m.content.trim().length > 0)
        .map((m) => ({
          role: m.role,
          content: m.content,
          attachmentIds: getMessageAttachmentIds(m.id),
        }));

      if (historyForApi.length === 0) return;

      await deleteFirestoreMessagesByIds(activeConversationId, idsToDelete);

      const freshAssistantId = createId();
      const assistantOrder = Date.now();

      await runAssistantStream({
        conversationId: activeConversationId,
        assistantMessageId: freshAssistantId,
        assistantOrder,
        historyForApi,
        mode: 'default',
        isIncognito: false,
      });
    },
    [
      activeConversationId,
      currentUser,
      getMessageAttachmentIds,
      incognitoConversationId,
      isGenerating,
      isIncognitoMode,
      runAssistantStream,
    ]
  );

  const handleContinue = useCallback(
    async (assistantMessageId: string) => {
      if (!currentUser || isGenerating) return;

      if (isIncognitoMode) {
        const currentList = incognitoMessagesRef.current;
        const idx = currentList.findIndex((m) => m.id === assistantMessageId);
        if (idx === -1) return;

        const targetMsg = currentList[idx];
        const historySlice = currentList.slice(0, idx + 1);
        const historyForApi: ApiChatMessage[] = historySlice
          .filter((m) => m.content.trim().length > 0)
          .map((m) => ({
            role: m.role,
            content: m.content,
            attachmentIds: getMessageAttachmentIds(m.id) || m.attachmentIds,
          }));

        if (historyForApi.length === 0) return;

        await runAssistantStream({
          conversationId: incognitoConversationId,
          assistantMessageId,
          assistantOrder: targetMsg.createdAt,
          historyForApi,
          mode: 'continue',
          existingAssistantContent: targetMsg.content,
          isIncognito: true,
        });
        return;
      }

      if (!activeConversationId) return;
      const currentList = activeMessagesRef.current;
      const idx = currentList.findIndex((m) => m.id === assistantMessageId);
      if (idx === -1) return;

      const targetMsg = currentList[idx];
      const historySlice = currentList.slice(0, idx + 1);
      const historyForApi: ApiChatMessage[] = historySlice
        .filter((m) => m.content.trim().length > 0)
        .map((m) => ({
          role: m.role,
          content: m.content,
          attachmentIds: getMessageAttachmentIds(m.id),
        }));

      if (historyForApi.length === 0) return;

      await runAssistantStream({
        conversationId: activeConversationId,
        assistantMessageId,
        assistantOrder: targetMsg.createdAt,
        historyForApi,
        mode: 'continue',
        existingAssistantContent: targetMsg.content,
        isIncognito: false,
      });
    },
    [
      activeConversationId,
      currentUser,
      getMessageAttachmentIds,
      incognitoConversationId,
      isGenerating,
      isIncognitoMode,
      runAssistantStream,
    ]
  );

  const handleRetry = useCallback(async () => {
    const ctx = lastRetryRef.current;
    if (!ctx || isGenerating) return;

    const currentDraft = chatInputRef.current?.getValue().trim() ?? '';
    if (ctx.originalUserDraft && currentDraft === ctx.originalUserDraft.trim()) {
      chatInputRef.current?.clear();
    }

    await runAssistantStream(ctx);
  }, [isGenerating, runAssistantStream]);

  const handleFeedback = useCallback(
    (messageId: string, feedback: MessageFeedback) => {
      if (isIncognitoMode) {
        setIncognitoMessages((prev) =>
          prev.map((m) => (m.id === messageId ? { ...m, feedback } : m))
        );
        return;
      }
      if (!activeConversationId) return;
      void updateFirestoreMessageFeedback(activeConversationId, messageId, feedback);
    },
    [activeConversationId, isIncognitoMode]
  );

  const handleSelectConversation = useCallback(
    (id: string) => {
      const selectTarget = () => {
        if (id === activeConversationId && !isIncognitoMode) return;
        ttsController.stop();
        stopActiveGeneration();
        setIsGenerating(false);
        setStreamingMessage(null);
        setError(null);
        lastRetryRef.current = null;
        setActiveConversationId(id);
        navigateRoute('/chat');
      };

      if (isIncognitoMode) {
        requestExitIncognitoIfNeeded(selectTarget);
        return;
      }
      selectTarget();
    },
    [
      activeConversationId,
      isIncognitoMode,
      navigateRoute,
      requestExitIncognitoIfNeeded,
      stopActiveGeneration,
    ]
  );

  const handleTogglePinConversation = useCallback(
    (id: string, nextPinned: boolean) => {
      // Optimistically update local conversation state for instant sidebar feedback
      setConversations((prev) =>
        prev.map((c) => (c.id === id ? { ...c, isPinned: nextPinned } : c))
      );
      void updateFirestoreConversationPin(id, nextPinned);
    },
    []
  );

  const handleRenameConversation = useCallback((id: string, newTitle: string) => {
    setConversations((prev) =>
      prev.map((c) => (c.id === id ? { ...c, title: newTitle, isAutoTitled: false } : c))
    );
    void updateFirestoreConversationTitle(id, newTitle, false);
  }, []);

  const handleDeleteConversation = useCallback(
    (id: string) => {
      if (!currentUser) return;
      if (id === activeConversationId && !isIncognitoMode) {
        ttsController.stop();
        stopActiveGeneration();
        setIsGenerating(false);
        setStreamingMessage(null);
        setError(null);
        lastRetryRef.current = null;
        setActiveConversationId(null);
        setActiveMessages([]);
      }
      setConversationMessagesCache((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      void deleteFirestoreConversation(currentUser.uid, id);
      void cleanupServerAttachments(id);
    },
    [activeConversationId, currentUser, isIncognitoMode, stopActiveGeneration]
  );

  const handleClearAllConversations = useCallback(async () => {
    if (!currentUser) return;
    ttsController.stop();
    stopActiveGeneration();
    setIsGenerating(false);
    setStreamingMessage(null);
    setError(null);
    lastRetryRef.current = null;
    setActiveConversationId(null);
    setActiveMessages([]);
    setConversationMessagesCache({});
    setSessionMessageMaps({});
    setSessionMessageLinkSources({});
    setSessionLocationPrompts({});
    await deleteAllUserConversations(currentUser.uid);
    void cleanupServerAttachments();
  }, [currentUser, stopActiveGeneration]);

  const handleUpdateSettings = useCallback(
    async (patch: Partial<UserSettings>) => {
      const normalizedPatch: Partial<UserSettings> = { ...patch };
      if (typeof patch.displayName === 'string') {
        const cleaned = patch.displayName
          .replace(/[\r\n\t]+/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 80);
        if (!cleaned) {
          throw new Error('Display name cannot be empty.');
        }
        normalizedPatch.displayName = cleaned;
      }

      setSettings((prev) => {
        const next = { ...prev, ...normalizedPatch };
        saveUserSettings(next);
        return next;
      });

      if (currentUser) {
        if (normalizedPatch.displayName) {
          await updateProfile(currentUser, { displayName: normalizedPatch.displayName });
        }
        await updateUserProfilePreferences(currentUser.uid, {
          displayName: normalizedPatch.displayName,
          enterToSend: normalizedPatch.enterToSend,
          ttsEnabled: normalizedPatch.ttsEnabled,
          ttsAutoDetectLanguage: normalizedPatch.ttsAutoDetectLanguage,
          ttsDefaultVoice: normalizedPatch.ttsDefaultVoice,
          ttsSpeed: normalizedPatch.ttsSpeed,
          ttsPitch: normalizedPatch.ttsPitch,
          ttsModelVoices: normalizedPatch.ttsModelVoices,
          preferredModelProfile: normalizedPatch.preferredModelProfile,
        });
        setUserProfile((prev) =>
          prev
            ? {
                ...prev,
                displayName: normalizedPatch.displayName ?? prev.displayName,
                enterToSend: normalizedPatch.enterToSend ?? prev.enterToSend,
                ttsEnabled: normalizedPatch.ttsEnabled ?? prev.ttsEnabled,
                ttsAutoDetectLanguage:
                  normalizedPatch.ttsAutoDetectLanguage ?? prev.ttsAutoDetectLanguage,
                ttsDefaultVoice: normalizedPatch.ttsDefaultVoice ?? prev.ttsDefaultVoice,
                ttsSpeed: normalizedPatch.ttsSpeed ?? prev.ttsSpeed,
                ttsPitch: normalizedPatch.ttsPitch ?? prev.ttsPitch,
                ttsModelVoices: normalizedPatch.ttsModelVoices
                  ? { ...(prev.ttsModelVoices || {}), ...normalizedPatch.ttsModelVoices }
                  : prev.ttsModelVoices,
                preferredModelProfile:
                  normalizedPatch.preferredModelProfile ?? prev.preferredModelProfile,
              }
            : prev
        );
      }
    },
    [currentUser]
  );

  const handleSaveOnboardingDisplayName = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      const cleaned = onboardingNameInput
        .replace(/[\r\n\t]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 80);
      if (!cleaned) {
        setOnboardingNameError('Please enter your preferred display name.');
        return;
      }
      setIsSavingOnboardingName(true);
      setOnboardingNameError(null);
      try {
        await handleUpdateSettings({ displayName: cleaned });
        setNeedsDisplayNameModal(false);
        setOnboardingNameInput('');
      } catch (err) {
        setOnboardingNameError(
          err instanceof Error
            ? err.message
            : 'Could not save your display name. Please try again.'
        );
      } finally {
        setIsSavingOnboardingName(false);
      }
    },
    [handleUpdateSettings, onboardingNameInput]
  );

  const handleUpdateThemePreference = useCallback(
    async (nextTheme: ThemePreference) => {
      if (!currentUser) return;
      await updateUserProfilePreferences(currentUser.uid, { theme: nextTheme });
      setUserProfile((prev) => (prev ? { ...prev, theme: nextTheme } : prev));
    },
    [currentUser]
  );

  const handleSendEmailVerification = useCallback(async () => {
    if (!auth.currentUser) return;
    await sendEmailVerification(auth.currentUser);
    setVerifyBannerStatus('Verification email sent. Please check your inbox.');
  }, []);

  const handleRefreshEmailVerification = useCallback(async () => {
    if (!auth.currentUser) return;
    await auth.currentUser.reload();
    await auth.currentUser.getIdToken(true);
    const verified = Boolean(auth.currentUser.emailVerified);
    setEmailVerified(verified);
    if (verified) {
      setVerifyBannerStatus('Email verified.');
      if (!userProfile) {
        try {
          const { profile, needsDisplayNamePrompt } = await ensureUserProfile(
            auth.currentUser,
            {
              preferredDisplayName: settings.displayName || undefined,
              initialTheme: theme,
              initialEnterToSend: settings.enterToSend,
            }
          );
          setUserProfile(profile);
          setMemoryEnabled(profile.memoryEnabled !== false);
          const hydratedSettings: UserSettings = {
            displayName: profile.displayName,
            enterToSend: profile.enterToSend,
            memoryEnabled: profile.memoryEnabled !== false,
            ttsEnabled: profile.ttsEnabled !== false,
            ttsAutoDetectLanguage: profile.ttsAutoDetectLanguage !== false,
            ttsDefaultVoice: profile.ttsDefaultVoice,
            ttsSpeed: profile.ttsSpeed,
            ttsPitch: profile.ttsPitch,
            ttsModelVoices: profile.ttsModelVoices,
            preferredModelProfile: profile.preferredModelProfile,
          };
          setSettings(hydratedSettings);
          saveUserSettings(hydratedSettings);
          setNeedsDisplayNameModal(needsDisplayNamePrompt);
        } catch (err) {
          console.error('Error hydrating profile after email verification:', err);
        }
      }
    }
  }, [settings.displayName, settings.enterToSend, theme, userProfile]);

  const handleExportConversations = useCallback(async () => {
    if (!currentUser) return;
    const fullConversations = await fetchAllUserConversationsWithMessages(currentUser.uid);
    exportConversationsToFile(fullConversations);
  }, [currentUser]);

  // Personal Memory CRUD handlers (backend-authenticated + synced via Firestore listener)
  const handleToggleMemoryEnabled = useCallback(
    async (enabled: boolean) => {
      if (!currentUser) return;
      await setMemoryEnabledApi(enabled);
      setMemoryEnabled(enabled);
      setUserProfile((prev) => (prev ? { ...prev, memoryEnabled: enabled } : prev));
      setSettings((prev) => {
        const next = { ...prev, memoryEnabled: enabled };
        saveUserSettings(next);
        return next;
      });
    },
    [currentUser]
  );

  const handleAddMemory = useCallback(
    async (payload: { category: MemoryCategory; memoryContent: string }) => {
      if (!currentUser) return;
      await saveUserMemoryApi({
        category: payload.category,
        memoryContent: payload.memoryContent,
        sourceConversationId:
          !isIncognitoMode && activeConversationId ? activeConversationId : undefined,
      });
    },
    [activeConversationId, currentUser, isIncognitoMode]
  );

  const handleUpdateMemory = useCallback(
    async (memoryId: string, patch: { category: MemoryCategory; memoryContent: string }) => {
      if (!currentUser) return;
      await updateUserMemoryApi(memoryId, patch);
    },
    [currentUser]
  );

  const handleDeleteMemory = useCallback(
    async (memoryId: string) => {
      if (!currentUser) return;
      await deleteUserMemoryApi(memoryId);
    },
    [currentUser]
  );

  const handleClearAllMemories = useCallback(async () => {
    if (!currentUser) return;
    await clearAllUserMemoriesApi();
    setPendingMemorySuggestions([]);
  }, [currentUser]);

  const handleAcceptMemorySuggestion = useCallback(
    async (suggestion: MemorySuggestion) => {
      setPendingMemorySuggestions((prev) =>
        prev.filter((s) => s.memoryContent !== suggestion.memoryContent)
      );
      try {
        await saveUserMemoryApi({
          category: suggestion.category,
          memoryKey: suggestion.memoryKey,
          memoryContent: suggestion.memoryContent,
          importance: suggestion.importance,
          sourceConversationId:
            !isIncognitoMode && activeConversationId ? activeConversationId : undefined,
        });
        showTransientMemoryNotice(`Saved to memory: "${suggestion.memoryContent}"`);
      } catch (err) {
        showTransientMemoryNotice(
          err instanceof Error ? err.message : 'Could not save suggested memory.'
        );
      }
    },
    [activeConversationId, isIncognitoMode, showTransientMemoryNotice]
  );

  const handleDismissMemorySuggestion = useCallback((memoryContent: string) => {
    setPendingMemorySuggestions((prev) =>
      prev.filter((s) => s.memoryContent !== memoryContent)
    );
  }, []);

  const handleSignOut = useCallback(async () => {
    ttsController.stop();
    stopActiveGeneration();
    if (isIncognitoMode && incognitoConversationId) {
      void cleanupServerAttachments(incognitoConversationId);
    }
    setIsIncognitoMode(false);
    setIncognitoMessages([]);
    setSettingsModal((prev) => ({ ...prev, open: false }));
    setAdminModalOpen(false);
    setActiveConversationId(null);
    setComposerAttachments([]);
    setSessionMessageMaps({});
    setSessionMessageLinkSources({});
    setSessionLocationPrompts({});
    transientUserLocationRef.current = null;
    await signOut(auth);
    navigateRoute('/login', true);
  }, [incognitoConversationId, isIncognitoMode, navigateRoute, stopActiveGeneration]);

  const handleDeleteAccount = useCallback(async () => {
    if (!currentUser) return;
    stopActiveGeneration();
    const uid = currentUser.uid;
    await cleanupServerAttachments();
    await deleteUserAccountData(uid);
    await deleteUser(currentUser);
    setIsIncognitoMode(false);
    setIncognitoMessages([]);
    setSettingsModal((prev) => ({ ...prev, open: false }));
    setAdminModalOpen(false);
    setActiveConversationId(null);
    setComposerAttachments([]);
    setSessionMessageMaps({});
    setSessionMessageLinkSources({});
    setSessionLocationPrompts({});
    transientUserLocationRef.current = null;
    navigateRoute('/login', true);
  }, [currentUser, navigateRoute, stopActiveGeneration]);

  // Stable memoized UI handlers so React.memo holds across Sidebar, Header, ChatWindow, WelcomeScreen & ChatInput
  const handleDismissError = useCallback(() => setError(null), []);
  const handleOpenCamera = useCallback(() => setIsCameraModalOpen(true), []);
  const handleToggleDesktopSidebar = useCallback(
    () => setIsSidebarCollapsed((prev) => !prev),
    []
  );
  const handleOpenMobileSidebar = useCallback(() => setIsMobileSidebarOpen(true), []);
  const handleCloseMobileSidebar = useCallback(() => setIsMobileSidebarOpen(false), []);
  const handleLoadMoreConversations = useCallback(
    () => setConversationLimit((prev) => prev + 100),
    []
  );
  const handleOpenSettings = useCallback(
    (tab: SettingsTab) => {
      setSettingsModal({ open: true, tab });
      navigateRoute(tab === 'account' ? '/account' : '/settings');
    },
    [navigateRoute]
  );
  const handleOpenAdmin = useCallback(() => {
    if (adminAuthChecked && isAdmin) {
      setAccessDenied(false);
      setIsAdminRoute(true);
      setAdminModalOpen(true);
      navigateRoute('/admin');
    } else {
      setAccessDenied(true);
      setIsAdminRoute(true);
      navigateRoute('/admin');
    }
  }, [adminAuthChecked, isAdmin, navigateRoute]);
  const handleSignOutTrigger = useCallback(() => {
    void handleSignOut();
  }, [handleSignOut]);
  const handlePersistMessageContent = useCallback(
    (messageId: string, newContent: string) => {
      if (isIncognitoMode) {
        setIncognitoMessages((prev) =>
          prev.map((m) => (m.id === messageId ? { ...m, content: newContent } : m))
        );
        return;
      }
      if (!activeConversationId) return;
      void updateFirestoreMessageContent(activeConversationId, messageId, newContent);
    },
    [activeConversationId, isIncognitoMode]
  );
  const handleSendPrompt = useCallback(
    (prompt: string, detectedLanguage?: string | null) => {
      void handleSendMessage(prompt, detectedLanguage);
    },
    [handleSendMessage]
  );

  // Explicit user-initiated location access & interactive map update handlers
  const handleDismissLocationPrompt = useCallback(
    (messageId: string) => {
      setSessionLocationPrompts((prev) => {
        const existing = prev[messageId];
        if (!existing) return prev;
        return {
          ...prev,
          [messageId]: { ...existing, dismissed: true },
        };
      });
      if (isIncognitoMode) {
        setIncognitoMessages((prev) =>
          prev.map((m) =>
            m.id === messageId && m.locationPrompt
              ? { ...m, locationPrompt: { ...m.locationPrompt, dismissed: true } }
              : m
          )
        );
      }
    },
    [isIncognitoMode]
  );

  const handleEnterLocationManually = useCallback(() => {
    chatInputRef.current?.setText('My location is ');
  }, []);

  const handleAllowLocation = useCallback(
    async (pendingQuery: string) => {
      if (isGenerating) return;
      try {
        const res = await requestCurrentBrowserLocation();
        if (!res.ok || !res.location) {
          setError({
            code: res.status === 'denied' ? 'LOCATION_ACCESS_DENIED' : 'LOCATION_ERROR',
            message: `${res.errorMessage || 'Could not determine your device location.'} ${LOCATION_REVOKE_HELP}`,
            retryable: res.status !== 'unsupported',
          });
          return;
        }
        const loc = res.location;
        transientUserLocationRef.current = loc;

        // Dismiss open location prompt cards once location has been granted
        setSessionLocationPrompts((prev) => {
          const next = { ...prev };
          for (const key of Object.keys(next)) {
            next[key] = { ...next[key], dismissed: true };
          }
          return next;
        });
        if (isIncognitoMode) {
          setIncognitoMessages((prev) =>
            prev.map((m) =>
              m.locationPrompt
                ? { ...m, locationPrompt: { ...m.locationPrompt, dismissed: true } }
                : m
            )
          );
        }

        const queryToRun = pendingQuery.trim() || 'Where am I?';
        await handleSendMessage(queryToRun, null, loc);
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : 'Could not determine your device location.';
        setError({
          code: 'LOCATION_ACCESS_DENIED',
          message: `${msg} ${LOCATION_REVOKE_HELP}`,
          retryable: false,
        });
      }
    },
    [handleSendMessage, isGenerating, isIncognitoMode]
  );

  const handleMapDataUpdated = useCallback(
    (messageId: string, updated: MapDataPayload) => {
      setSessionMessageMaps((prev) => ({
        ...prev,
        [messageId]: updated,
      }));
      if (isIncognitoMode) {
        setIncognitoMessages((prev) =>
          prev.map((m) => (m.id === messageId ? { ...m, mapData: updated } : m))
        );
      }
    },
    [isIncognitoMode]
  );

  // Initial Auth Boot Screen
  if (!authReady) {
    return (
      <div className="flex h-dvh w-full flex-col items-center justify-center bg-[var(--bg-main)] text-[var(--text-primary)]">
        <NexGPTLogo size={40} />
        <div className="mt-4 flex items-center gap-2 text-xs text-[var(--text-secondary)]">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
          <span>Loading NexGPT AI...</span>
        </div>
      </div>
    );
  }

  // Unauthenticated Route -> Sign-In Screen (/login)
  if (!currentUser) {
    return (
      <AuthScreen
        onAuthenticated={(preferredName) => {
          preferredNameRef.current = preferredName;
          if (resolveRouteFromPathname(window.location.pathname) !== '/admin') {
            navigateRoute('/chat', true);
          }
        }}
      />
    );
  }

  // While directly visiting /admin, wait for authoritative server-side verification
  if (isAdminRoute && !adminAuthChecked) {
    return (
      <div className="flex h-dvh w-full flex-col items-center justify-center bg-[var(--bg-main)] text-[var(--text-primary)]">
        <NexGPTLogo size={40} />
        <div className="mt-4 flex items-center gap-2 text-xs text-[var(--text-secondary)]">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
          <span>Verifying administrator authorization...</span>
        </div>
      </div>
    );
  }

  // Dedicated 403 Access Denied page for any non-admin attempting to open /admin
  if (accessDenied) {
    return (
      <AccessDeniedPage
        userEmail={currentUser.email || undefined}
        onReturnToChat={() => {
          setAccessDenied(false);
          setIsAdminRoute(false);
          setAdminModalOpen(false);
          navigateRoute('/chat', true);
        }}
      />
    );
  }

  const effectiveEmail = userProfile?.email || currentUser.email || '';
  const effectiveProvider = userProfile?.authProvider || detectAuthProvider(currentUser);
  const showEmailVerificationBanner =
    Boolean(effectiveEmail) &&
    effectiveProvider === 'password' &&
    !emailVerified;

  const hasActiveChatMessages =
    (isIncognitoMode || Boolean(activeConversationId)) && displayedMessages.length > 0;

  return (
    <div className="nexgpt-app-shell flex w-full overflow-hidden bg-[var(--bg-main)] text-[var(--text-primary)]">
      <Sidebar
        conversations={conversations}
        activeConversationId={activeConversationId}
        isIncognitoMode={isIncognitoMode}
        messageCache={conversationMessagesCache}
        userProfile={userProfile}
        displayName={userProfile?.displayName || settings.displayName}
        isAdmin={adminAuthChecked && isAdmin}
        hasMoreConversations={conversations.length >= conversationLimit}
        onLoadMoreConversations={handleLoadMoreConversations}
        isDesktopCollapsed={isSidebarCollapsed}
        isMobileOpen={isMobileSidebarOpen}
        onToggleDesktopCollapse={handleToggleDesktopSidebar}
        onCloseMobile={handleCloseMobileSidebar}
        onNewChat={handleNewChat}
        onStartIncognitoChat={handleStartOrToggleIncognito}
        onSelectConversation={handleSelectConversation}
        onTogglePinConversation={handleTogglePinConversation}
        onRenameConversation={handleRenameConversation}
        onDeleteConversation={handleDeleteConversation}
        onOpenSettings={handleOpenSettings}
        onOpenAdmin={handleOpenAdmin}
        onSignOut={handleSignOutTrigger}
      />

      <main className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-main)]">
        <ChatHeader
          title={activeConversationMeta?.title}
          isSidebarCollapsed={isSidebarCollapsed}
          isIncognitoMode={isIncognitoMode}
          onToggleDesktopSidebar={handleToggleDesktopSidebar}
          onOpenMobileSidebar={handleOpenMobileSidebar}
          onNewChat={handleNewChat}
          onToggleIncognito={handleStartOrToggleIncognito}
        />

        {/* Active Incognito Session Top Notice Banner when messages exist */}
        {isIncognitoMode && displayedMessages.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-4 py-2 text-xs">
            <div className="flex items-center gap-2 text-[var(--text-secondary)]">
              <EyeOff className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
              <span>
                <strong className="font-semibold text-[var(--text-primary)]">
                  Incognito Chat:
                </strong>{' '}
                Messages and attachments in this session aren&apos;t saved to your history.
              </span>
            </div>
            <button
              type="button"
              onClick={handleStartOrToggleIncognito}
              className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-main)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
            >
              <X className="h-3 w-3" />
              <span>Exit Incognito</span>
            </button>
          </div>
        )}

        {/* Email verification notice for unverified email/password accounts */}
        {showEmailVerificationBanner && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-4 py-2 text-xs">
            <div className="flex items-center gap-2 text-[var(--text-secondary)]">
              <Mail className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
              <span>
                Please verify your email address ({effectiveEmail}) to sync chat history across devices.
              </span>
              {verifyBannerStatus && (
                <span className="inline-flex items-center gap-1 font-medium text-[var(--accent)]">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {verifyBannerStatus}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleSendEmailVerification()}
                className="font-medium text-[var(--accent)] hover:text-[var(--accent-hover)]"
              >
                Resend link
              </button>
              <span aria-hidden="true" className="text-[var(--text-muted)]">
                ·
              </span>
              <button
                type="button"
                onClick={() => void handleRefreshEmailVerification()}
                className="font-medium text-[var(--text-primary)] hover:text-[var(--accent)]"
              >
                I&apos;ve verified
              </button>
            </div>
          </div>
        )}

        {/* Demo Key Google Maps API Quota Exceeded Banner */}
        {mapsQuotaExceededBanner && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-300/70 bg-amber-50/90 px-4 py-2 text-xs text-amber-950 dark:border-amber-800/70 dark:bg-amber-950/40 dark:text-amber-100"
          >
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
              <span>
                The Google Maps Platform Demo Key has reached its rate or daily quota limit. For higher or production traffic, replace the Demo Key with a dedicated Maps API key.{' '}
                <a
                  href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-semibold underline underline-offset-2"
                >
                  Learn more
                </a>
              </span>
            </div>
            <button
              type="button"
              onClick={() => setMapsQuotaExceededBanner(false)}
              aria-label="Dismiss Google Maps quota notice"
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-amber-700 hover:bg-amber-200/60 dark:text-amber-300 dark:hover:bg-amber-900/50"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {hasActiveChatMessages ? (
          <ChatWindow
            conversationId={isIncognitoMode ? incognitoConversationId : activeConversationId}
            messages={displayedMessages}
            isGenerating={isGenerating}
            error={error}
            ttsSettings={settings}
            onRetry={handleRetry}
            onDismissError={handleDismissError}
            onEditResend={handleEditResend}
            onRegenerate={handleRegenerate}
            onContinue={handleContinue}
            onFeedback={handleFeedback}
            onPersistMessageContent={handlePersistMessageContent}
            onSelectFollowUp={handleSendPrompt}
            onAllowLocation={(q) => void handleAllowLocation(q)}
            onEnterLocationManually={handleEnterLocationManually}
            onDismissLocationPrompt={handleDismissLocationPrompt}
            onMapDataUpdated={handleMapDataUpdated}
          />
        ) : (
          <WelcomeScreen
            userName={userProfile?.displayName || settings.displayName}
            onSelectPrompt={handleSendPrompt}
            disabled={isGenerating}
            isIncognitoMode={isIncognitoMode}
            onToggleIncognito={handleStartOrToggleIncognito}
          />
        )}

        {/* Subtle Personal Memory Status / Confirmation Strip */}
        {(memoryNotice || pendingMemorySuggestions.length > 0) && (
          <div className="mx-auto w-full max-w-[48rem] px-3 pt-1 sm:px-4">
            {memoryNotice && (
              <div className="mb-1.5 flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-3 py-2 text-xs text-[var(--text-secondary)]">
                <div className="flex min-w-0 items-center gap-2">
                  <Brain className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                  <span className="truncate text-[var(--text-primary)]">{memoryNotice}</span>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleOpenSettings('memory')}
                    className="font-medium text-[var(--accent)] hover:text-[var(--accent-hover)]"
                  >
                    Manage
                  </button>
                  <button
                    type="button"
                    aria-label="Dismiss memory notice"
                    onClick={() => setMemoryNotice(null)}
                    className="inline-flex h-5 w-5 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              </div>
            )}

            {pendingMemorySuggestions.map((suggestion) => (
              <div
                key={`${suggestion.memoryKey}:${suggestion.memoryContent}`}
                className="mb-1.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-3 py-2 text-xs"
              >
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <Brain className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                  <span className="text-[var(--text-secondary)]">
                    Save to Personal Memory?{' '}
                    <strong className="font-medium text-[var(--text-primary)]">
                      {suggestion.memoryContent}
                    </strong>
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleAcceptMemorySuggestion(suggestion)}
                    className="rounded-lg bg-[var(--accent)] px-2.5 py-1 text-[11px] font-medium text-white transition-colors hover:bg-[var(--accent-hover)]"
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDismissMemorySuggestion(suggestion.memoryContent)}
                    className="rounded-lg px-2 py-1 text-[11px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        <ChatInput
          ref={chatInputRef}
          onSend={handleSendPrompt}
          onStop={stopActiveGeneration}
          isGenerating={isGenerating}
          enterToSend={settings.enterToSend}
          autoFocusTrigger={isIncognitoMode ? incognitoConversationId : activeConversationId}
          attachments={composerAttachments}
          onSelectFiles={handleSelectFiles}
          onRemoveAttachment={handleRemoveAttachment}
          onRetryAttachment={handleRetryAttachment}
          onOpenCamera={handleOpenCamera}
        />
      </main>

      {/* Exit Incognito Confirmation Dialog */}
      {pendingIncognitoExitAction && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="exit-incognito-title"
        >
          <div className="w-full max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-5 shadow-2xl">
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent)]">
                <EyeOff className="h-5 w-5" />
              </div>
              <div className="min-w-0 flex-1">
                <h3
                  id="exit-incognito-title"
                  className="text-base font-semibold text-[var(--text-primary)]"
                >
                  Exit Incognito Chat?
                </h3>
                <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                  Leaving Incognito mode will permanently discard this temporary conversation and remove any uploaded attachments.
                </p>
              </div>
            </div>

            <div className="mt-5 flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setPendingIncognitoExitAction(null)}
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-4 py-2 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
              >
                Stay in Incognito
              </button>
              <button
                type="button"
                onClick={() => {
                  const action = pendingIncognitoExitAction;
                  setPendingIncognitoExitAction(null);
                  action();
                }}
                className="rounded-xl bg-[var(--danger)] px-4 py-2 text-xs font-semibold text-white transition-opacity hover:opacity-90"
              >
                Discard &amp; Exit
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Display Name Onboarding Modal (first login without an explicit name) */}
      {needsDisplayNameModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="onboarding-name-title"
        >
          <form
            onSubmit={(e) => void handleSaveOnboardingDisplayName(e)}
            className="w-full max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-6 shadow-2xl"
          >
            <div className="flex items-center gap-3">
              <NexGPTLogo size={34} />
              <div>
                <h3
                  id="onboarding-name-title"
                  className="text-base font-semibold text-[var(--text-primary)]"
                >
                  What should we call you?
                </h3>
                <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                  Your display name personalizes your NexGPT AI welcome greeting across devices.
                </p>
              </div>
            </div>

            <div className="mt-5">
              <label
                htmlFor="onboarding-display-name"
                className="block text-xs font-medium text-[var(--text-primary)]"
              >
                Preferred display name
              </label>
              <input
                id="onboarding-display-name"
                type="text"
                autoFocus
                maxLength={80}
                value={onboardingNameInput}
                onChange={(e) => {
                  setOnboardingNameInput(e.target.value);
                  if (onboardingNameError) setOnboardingNameError(null);
                }}
                placeholder="Enter your name"
                className="mt-1.5 h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-3.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
              />
              {onboardingNameError && (
                <p className="mt-2 text-xs text-[var(--danger)]">{onboardingNameError}</p>
              )}
            </div>

            <div className="mt-5 flex items-center justify-end gap-2.5">
              <button
                type="button"
                disabled={isSavingOnboardingName}
                onClick={() => {
                  setNeedsDisplayNameModal(false);
                  setOnboardingNameError(null);
                }}
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-4 py-2 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-50"
              >
                Skip for now
              </button>
              <button
                type="submit"
                disabled={isSavingOnboardingName}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent)] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-50"
              >
                {isSavingOnboardingName && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>Save &amp; Continue</span>
              </button>
            </div>
          </form>
        </div>
      )}

      <CameraModal
        isOpen={isCameraModalOpen}
        onClose={() => setIsCameraModalOpen(false)}
        onCaptureFile={(file, previewUrl) => {
          void processSingleFileAttachment(file, previewUrl);
        }}
      />

      <SettingsPanel
        isOpen={settingsModal.open}
        initialTab={settingsModal.tab}
        userProfile={userProfile}
        emailVerified={emailVerified}
        settings={settings}
        conversationCount={conversations.length}
        memories={userMemories}
        memoryEnabled={memoryEnabled}
        onClose={() => {
          setSettingsModal((prev) => ({ ...prev, open: false }));
          navigateRoute('/chat');
        }}
        onUpdateSettings={handleUpdateSettings}
        onUpdateThemePreference={handleUpdateThemePreference}
        onSendEmailVerification={handleSendEmailVerification}
        onRefreshEmailVerification={handleRefreshEmailVerification}
        onExportConversations={handleExportConversations}
        onClearAllConversations={handleClearAllConversations}
        onToggleMemoryEnabled={handleToggleMemoryEnabled}
        onAddMemory={handleAddMemory}
        onUpdateMemory={handleUpdateMemory}
        onDeleteMemory={handleDeleteMemory}
        onClearAllMemories={handleClearAllMemories}
        onDeleteAccount={handleDeleteAccount}
        onSignOut={handleSignOut}
      />

      {adminAuthChecked && isAdmin && (
        <AdminPanel
          isOpen={adminModalOpen}
          adminUid={currentUser.uid}
          onClose={() => {
            setAdminModalOpen(false);
            setIsAdminRoute(false);
            navigateRoute('/chat');
          }}
          onUnauthorized={() => {
            setIsAdmin(false);
            setAdminModalOpen(false);
            setIsAdminRoute(true);
            setAccessDenied(true);
          }}
        />
      )}
    </div>
  );
}
