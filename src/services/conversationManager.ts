import {
  DEFAULT_MODEL_VOICE_MAP,
  isValidTTSVoiceId,
} from './ttsService';
import type {
  Conversation,
  ConversationGroup,
  DateGroupLabel,
  TTSModelVoiceMap,
  UserSettings,
} from '../types/chat';

const CONVERSATIONS_STORAGE_KEY = 'nexgpt_conversations_v1';
const SETTINGS_STORAGE_KEY = 'nexgpt_settings_v1';
const ACTIVE_CONVERSATION_KEY = 'nexgpt_active_conversation_v1';

export const DEFAULT_USER_SETTINGS: UserSettings = {
  enterToSend: true,
  displayName: '',
  ttsEnabled: true,
  ttsAutoDetectLanguage: true,
  ttsDefaultVoice: 'kore',
  ttsSpeed: 1.0,
  ttsPitch: 1.0,
  ttsModelVoices: { ...DEFAULT_MODEL_VOICE_MAP },
  preferredModelProfile: 'gemini-3.5-flash-lite',
};

export function createId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function deriveQuickTitle(message: string): string {
  const normalized = message.replace(/\s+/g, ' ').trim();
  if (!normalized) return 'New Chat';
  if (normalized.length <= 44) return normalized;
  const sliced = normalized.slice(0, 44);
  const lastSpace = sliced.lastIndexOf(' ');
  return `${lastSpace > 18 ? sliced.slice(0, lastSpace) : sliced}...`;
}

export function createConversation(initialTitle = 'New Chat'): Conversation {
  const now = Date.now();
  return {
    id: createId(),
    title: initialTitle,
    isAutoTitled: false,
    messages: [],
    createdAt: now,
    updatedAt: now,
  };
}

export function loadConversations(): { conversations: Conversation[]; error: string | null } {
  try {
    const raw = localStorage.getItem(CONVERSATIONS_STORAGE_KEY);
    if (!raw) {
      return { conversations: [], error: null };
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      return { conversations: [], error: null };
    }

    const valid: Conversation[] = parsed
      .filter(
        (item): item is Conversation =>
          Boolean(item) &&
          typeof item === 'object' &&
          typeof (item as Conversation).id === 'string' &&
          typeof (item as Conversation).title === 'string' &&
          Array.isArray((item as Conversation).messages)
      )
      .map((conv) => ({
        ...conv,
        isAutoTitled: Boolean(conv.isAutoTitled),
        createdAt: typeof conv.createdAt === 'number' ? conv.createdAt : Date.now(),
        updatedAt: typeof conv.updatedAt === 'number' ? conv.updatedAt : Date.now(),
        messages: conv.messages
          .filter(
            (m) =>
              m &&
              typeof m.id === 'string' &&
              (m.role === 'user' || m.role === 'assistant') &&
              typeof m.content === 'string'
          )
          .map((m) => ({
            ...m,
            isStreaming: false,
            feedback: m.feedback === 'up' || m.feedback === 'down' ? m.feedback : null,
          })),
      }))
      .sort((a, b) => b.updatedAt - a.updatedAt);

    return { conversations: valid, error: null };
  } catch {
    return {
      conversations: [],
      error: 'Unable to read locally saved conversations. Storage may be restricted by your browser.',
    };
  }
}

export function saveConversations(conversations: Conversation[]): string | null {
  try {
    const serializable = conversations.map((conv) => ({
      ...conv,
      messages: conv.messages.map((m) => ({
        ...m,
        isStreaming: false,
      })),
    }));
    localStorage.setItem(CONVERSATIONS_STORAGE_KEY, JSON.stringify(serializable));
    return null;
  } catch {
    return 'Could not save conversation history locally. Browser storage may be full or unavailable.';
  }
}

export function clearStoredConversations(): string | null {
  try {
    localStorage.removeItem(CONVERSATIONS_STORAGE_KEY);
    localStorage.removeItem(ACTIVE_CONVERSATION_KEY);
    return null;
  } catch {
    return 'Could not clear local browser storage.';
  }
}

export function loadActiveConversationId(userId?: string | null): string | null {
  try {
    if (userId) {
      const scoped = localStorage.getItem(`${ACTIVE_CONVERSATION_KEY}_${userId}`);
      if (scoped) return scoped;
    }
    return localStorage.getItem(ACTIVE_CONVERSATION_KEY);
  } catch {
    return null;
  }
}

export function saveActiveConversationId(id: string | null, userId?: string | null): void {
  try {
    const key = userId ? `${ACTIVE_CONVERSATION_KEY}_${userId}` : ACTIVE_CONVERSATION_KEY;
    if (id) {
      localStorage.setItem(key, id);
      localStorage.setItem(ACTIVE_CONVERSATION_KEY, id);
    } else {
      localStorage.removeItem(key);
      localStorage.removeItem(ACTIVE_CONVERSATION_KEY);
    }
  } catch {
    // Non-critical preference
  }
}

export function loadUserSettings(): UserSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return DEFAULT_USER_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<UserSettings>;

    const sanitizedModelVoices: TTSModelVoiceMap = { ...DEFAULT_MODEL_VOICE_MAP };
    if (parsed.ttsModelVoices && typeof parsed.ttsModelVoices === 'object') {
      for (const [modelKey, voiceVal] of Object.entries(parsed.ttsModelVoices)) {
        if (isValidTTSVoiceId(voiceVal) && modelKey in DEFAULT_MODEL_VOICE_MAP) {
          sanitizedModelVoices[modelKey] = voiceVal;
        }
      }
    }

    return {
      enterToSend: typeof parsed.enterToSend === 'boolean' ? parsed.enterToSend : true,
      displayName:
        typeof parsed.displayName === 'string' && parsed.displayName.trim()
          ? parsed.displayName.trim().slice(0, 80)
          : DEFAULT_USER_SETTINGS.displayName,
      ttsEnabled: typeof parsed.ttsEnabled === 'boolean' ? parsed.ttsEnabled : true,
      ttsAutoDetectLanguage:
        typeof parsed.ttsAutoDetectLanguage === 'boolean' ? parsed.ttsAutoDetectLanguage : true,
      ttsDefaultVoice: isValidTTSVoiceId(parsed.ttsDefaultVoice)
        ? parsed.ttsDefaultVoice
        : 'kore',
      ttsSpeed:
        typeof parsed.ttsSpeed === 'number' && Number.isFinite(parsed.ttsSpeed)
          ? Math.min(2.0, Math.max(0.5, Number(parsed.ttsSpeed.toFixed(2))))
          : 1.0,
      ttsPitch:
        typeof parsed.ttsPitch === 'number' && Number.isFinite(parsed.ttsPitch)
          ? Math.min(1.5, Math.max(0.5, Number(parsed.ttsPitch.toFixed(2))))
          : 1.0,
      ttsModelVoices: sanitizedModelVoices,
      preferredModelProfile:
        typeof parsed.preferredModelProfile === 'string' && parsed.preferredModelProfile.trim()
          ? parsed.preferredModelProfile.trim().slice(0, 64)
          : 'gemini-3.5-flash-lite',
    };
  } catch {
    return DEFAULT_USER_SETTINGS;
  }
}

export function saveUserSettings(settings: UserSettings): void {
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Non-critical preference
  }
}

export function filterConversations(
  conversations: Conversation[],
  query: string,
  messageCache?: Record<string, Array<{ content: string }>>
): Conversation[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return conversations;

  return conversations.filter((conv) => {
    if (conv.title.toLowerCase().includes(normalized)) {
      return true;
    }
    if (conv.searchSnippet && conv.searchSnippet.toLowerCase().includes(normalized)) {
      return true;
    }
    if (conv.messages.some((msg) => msg.content.toLowerCase().includes(normalized))) {
      return true;
    }
    const cached = messageCache?.[conv.id];
    if (cached && cached.some((msg) => msg.content.toLowerCase().includes(normalized))) {
      return true;
    }
    return false;
  });
}

export function groupConversationsByDate(conversations: Conversation[]): ConversationGroup[] {
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 24 * 60 * 60 * 1000;
  const startOfLast7Days = startOfToday - 7 * 24 * 60 * 60 * 1000;

  const buckets: Record<DateGroupLabel, Conversation[]> = {
    Pinned: [],
    Today: [],
    Yesterday: [],
    'Previous 7 Days': [],
    Older: [],
  };

  const sorted = [...conversations].sort((a, b) => b.updatedAt - a.updatedAt);

  for (const conv of sorted) {
    if (conv.isPinned) {
      buckets.Pinned.push(conv);
    } else if (conv.updatedAt >= startOfToday) {
      buckets.Today.push(conv);
    } else if (conv.updatedAt >= startOfYesterday) {
      buckets.Yesterday.push(conv);
    } else if (conv.updatedAt >= startOfLast7Days) {
      buckets['Previous 7 Days'].push(conv);
    } else {
      buckets.Older.push(conv);
    }
  }

  const order: DateGroupLabel[] = ['Pinned', 'Today', 'Yesterday', 'Previous 7 Days', 'Older'];
  return order
    .filter((label) => buckets[label].length > 0)
    .map((label) => ({ label, items: buckets[label] }));
}

export function exportConversationsToFile(conversations: Conversation[]): void {
  const payload = {
    application: 'NexGPT AI',
    exportedAt: new Date().toISOString(),
    conversationCount: conversations.length,
    conversations,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `nexgpt-conversations-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
