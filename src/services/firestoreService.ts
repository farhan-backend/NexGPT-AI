import type { User } from 'firebase/auth';
import {
  Timestamp,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { OperationType, db, handleFirestoreError } from '../lib/firebase';
import type {
  AdminQuotaConfig,
  AttachmentCategory,
  AuthProviderId,
  ChatMessage,
  Conversation,
  MemoryCategory,
  MessageAttachmentSummary,
  MessageFeedback,
  TTSModelVoiceMap,
  TTSVoiceId,
  ThemePreference,
  UserMemory,
  UserProfileRecord,
} from '../types/chat';
import { VALID_MEMORY_CATEGORIES } from '../types/chat';
import { isPlaceholderDisplayName } from '../utils/greeting';
import { DEFAULT_MODEL_VOICE_MAP, isValidTTSVoiceId } from './ttsService';

// Blueprint constraints from firebase-blueprint.json
const ID_REGEX = /^[a-zA-Z0-9_-]+$/;
const MAX_ID_LEN = 128;
const MAX_DISPLAY_NAME_LEN = 80;
const MAX_EMAIL_LEN = 254;
const MAX_PHONE_LEN = 32;
const MAX_PHOTO_URL_LEN = 1024;
const MAX_TITLE_LEN = 120;
const MAX_MESSAGE_CONTENT_LEN = 100000;
const MAX_MODEL_LEN = 64;

const ALLOWED_MODEL_VOICE_KEYS = [
  'gemini-3.5-flash-lite',
  'gemini-4-hydrogen',
  'gemini-4-neon',
  'gemini-4-argon',
  'gemini-4-carbon',
  'gpt-4o-mini',
] as const;

function sanitizeTtsModelVoicesMap(raw: unknown): TTSModelVoiceMap {
  const clean: TTSModelVoiceMap = { ...DEFAULT_MODEL_VOICE_MAP };
  if (!raw || typeof raw !== 'object') return clean;
  const obj = raw as Record<string, unknown>;
  for (const key of ALLOWED_MODEL_VOICE_KEYS) {
    if (isValidTTSVoiceId(obj[key])) {
      clean[key] = obj[key];
    }
  }
  return clean;
}

function sanitizeId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, MAX_ID_LEN);
  if (!cleaned || !ID_REGEX.test(cleaned)) {
    throw new Error('Invalid document identifier.');
  }
  return cleaned;
}

function toEpochMs(val: unknown, fallback = Date.now()): number {
  if (val instanceof Timestamp) {
    return val.toMillis();
  }
  if (typeof val === 'number' && Number.isFinite(val)) {
    return val;
  }
  if (
    val &&
    typeof val === 'object' &&
    'seconds' in val &&
    typeof (val as { seconds: unknown }).seconds === 'number'
  ) {
    return (val as { seconds: number }).seconds * 1000;
  }
  return fallback;
}

export function detectAuthProvider(user: User): AuthProviderId {
  const providers = user.providerData.map((p) => p.providerId);
  if (providers.includes('google.com')) return 'google.com';
  if (providers.includes('phone') || (user.phoneNumber && !user.email)) return 'phone';
  return 'password';
}

export function buildDefaultDisplayName(user: User, preferredName?: string): string {
  const candidate =
    preferredName?.trim() ||
    user.displayName?.trim() ||
    (user.email ? user.email.split('@')[0] : '') ||
    (user.phoneNumber ? `User ${user.phoneNumber.slice(-4)}` : 'NexGPT User');
  return candidate.slice(0, MAX_DISPLAY_NAME_LEN) || 'NexGPT User';
}

export interface EnsureUserProfileResult {
  profile: UserProfileRecord;
  needsDisplayNamePrompt: boolean;
}

export async function ensureUserProfile(
  user: User,
  options?: {
    preferredDisplayName?: string;
    initialTheme?: ThemePreference;
    initialEnterToSend?: boolean;
  }
): Promise<EnsureUserProfileResult> {
  const uid = sanitizeId(user.uid);
  const path = `users/${uid}`;
  const userRef = doc(db, 'users', uid);

  let existingSnap;
  try {
    existingSnap = await getDoc(userRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }

  const authProvider = detectAuthProvider(user);
  const email = (user.email || '').trim().slice(0, MAX_EMAIL_LEN);
  const phoneNumber = (user.phoneNumber || '').trim().slice(0, MAX_PHONE_LEN);
  const photoURL = (user.photoURL || '').trim().slice(0, MAX_PHOTO_URL_LEN);

  if (!existingSnap.exists()) {
    const hasExplicitName = Boolean(
      options?.preferredDisplayName?.trim() || user.displayName?.trim()
    );
    const displayName = buildDefaultDisplayName(user, options?.preferredDisplayName);
    const theme: ThemePreference = options?.initialTheme || 'system';
    const enterToSend =
      typeof options?.initialEnterToSend === 'boolean' ? options.initialEnterToSend : true;

    const payload = {
      uid,
      displayName,
      email,
      phoneNumber,
      photoURL,
      authProvider,
      theme,
      enterToSend,
      memoryEnabled: true,
      ttsEnabled: true,
      ttsAutoDetectLanguage: true,
      ttsDefaultVoice: 'kore' as TTSVoiceId,
      ttsSpeed: 1.0,
      ttsPitch: 1.0,
      ttsModelVoices: { ...DEFAULT_MODEL_VOICE_MAP },
      preferredModelProfile: 'gemini-3.5-flash-lite',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      lastActiveAt: serverTimestamp(),
    };

    try {
      await setDoc(userRef, payload);
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }

    const now = Date.now();
    return {
      profile: {
        uid,
        displayName,
        email,
        phoneNumber,
        photoURL,
        authProvider,
        theme,
        enterToSend,
        memoryEnabled: true,
        ttsEnabled: true,
        ttsAutoDetectLanguage: true,
        ttsDefaultVoice: 'kore',
        ttsSpeed: 1.0,
        ttsPitch: 1.0,
        ttsModelVoices: { ...DEFAULT_MODEL_VOICE_MAP },
        preferredModelProfile: 'gemini-3.5-flash-lite',
        createdAt: now,
        updatedAt: now,
        lastActiveAt: now,
      },
      needsDisplayNamePrompt: !hasExplicitName || isPlaceholderDisplayName(displayName),
    };
  }

  const data = existingSnap.data();
  const storedName =
    typeof data.displayName === 'string' ? data.displayName.trim() : '';
  const validStoredName =
    storedName && !isPlaceholderDisplayName(storedName) ? storedName : '';
  const hasExplicitName = Boolean(
    options?.preferredDisplayName?.trim() ||
      user.displayName?.trim() ||
      validStoredName
  );
  const displayName = (
    options?.preferredDisplayName?.trim() ||
    validStoredName ||
    buildDefaultDisplayName(user)
  ).slice(0, MAX_DISPLAY_NAME_LEN);

  const theme: ThemePreference =
    data.theme === 'light' || data.theme === 'dark' || data.theme === 'system'
      ? data.theme
      : 'system';
  const enterToSend = typeof data.enterToSend === 'boolean' ? data.enterToSend : true;
  const memoryEnabled = typeof data.memoryEnabled === 'boolean' ? data.memoryEnabled : true;
  const ttsEnabled = typeof data.ttsEnabled === 'boolean' ? data.ttsEnabled : true;
  const ttsAutoDetectLanguage =
    typeof data.ttsAutoDetectLanguage === 'boolean' ? data.ttsAutoDetectLanguage : true;
  const ttsDefaultVoice: TTSVoiceId = isValidTTSVoiceId(data.ttsDefaultVoice)
    ? data.ttsDefaultVoice
    : 'kore';
  const ttsSpeed =
    typeof data.ttsSpeed === 'number' && Number.isFinite(data.ttsSpeed)
      ? Math.min(2.0, Math.max(0.5, Number(data.ttsSpeed.toFixed(2))))
      : 1.0;
  const ttsPitch =
    typeof data.ttsPitch === 'number' && Number.isFinite(data.ttsPitch)
      ? Math.min(1.5, Math.max(0.5, Number(data.ttsPitch.toFixed(2))))
      : 1.0;
  const ttsModelVoices = sanitizeTtsModelVoicesMap(data.ttsModelVoices);
  const preferredModelProfile =
    typeof data.preferredModelProfile === 'string' && data.preferredModelProfile.trim()
      ? data.preferredModelProfile.trim().slice(0, MAX_MODEL_LEN)
      : 'gemini-3.5-flash-lite';

  try {
    await updateDoc(userRef, {
      displayName,
      email,
      phoneNumber,
      photoURL: photoURL || (typeof data.photoURL === 'string' ? data.photoURL.slice(0, MAX_PHOTO_URL_LEN) : ''),
      authProvider,
      updatedAt: serverTimestamp(),
      lastActiveAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }

  return {
    profile: {
      uid,
      displayName,
      email,
      phoneNumber,
      photoURL: photoURL || (typeof data.photoURL === 'string' ? data.photoURL : ''),
      authProvider,
      theme,
      enterToSend,
      memoryEnabled,
      ttsEnabled,
      ttsAutoDetectLanguage,
      ttsDefaultVoice,
      ttsSpeed,
      ttsPitch,
      ttsModelVoices,
      preferredModelProfile,
      createdAt: toEpochMs(data.createdAt),
      updatedAt: Date.now(),
      lastActiveAt: Date.now(),
    },
    needsDisplayNamePrompt: !hasExplicitName,
  };
}

export async function updateUserProfilePreferences(
  uid: string,
  patch: {
    displayName?: string;
    theme?: ThemePreference;
    enterToSend?: boolean;
    memoryEnabled?: boolean;
    ttsEnabled?: boolean;
    ttsAutoDetectLanguage?: boolean;
    ttsDefaultVoice?: TTSVoiceId;
    ttsSpeed?: number;
    ttsPitch?: number;
    ttsModelVoices?: TTSModelVoiceMap;
    preferredModelProfile?: string;
  }
): Promise<void> {
  const safeUid = sanitizeId(uid);
  const path = `users/${safeUid}`;
  const userRef = doc(db, 'users', safeUid);

  const updates: Record<string, unknown> = {
    updatedAt: serverTimestamp(),
    lastActiveAt: serverTimestamp(),
  };

  if (typeof patch.displayName === 'string' && patch.displayName.trim()) {
    updates.displayName = patch.displayName.trim().slice(0, MAX_DISPLAY_NAME_LEN);
  }
  if (
    patch.theme === 'light' ||
    patch.theme === 'dark' ||
    patch.theme === 'system'
  ) {
    updates.theme = patch.theme;
  }
  if (typeof patch.enterToSend === 'boolean') {
    updates.enterToSend = patch.enterToSend;
  }
  if (typeof patch.memoryEnabled === 'boolean') {
    updates.memoryEnabled = patch.memoryEnabled;
  }
  if (typeof patch.ttsEnabled === 'boolean') {
    updates.ttsEnabled = patch.ttsEnabled;
  }
  if (typeof patch.ttsAutoDetectLanguage === 'boolean') {
    updates.ttsAutoDetectLanguage = patch.ttsAutoDetectLanguage;
  }
  if (isValidTTSVoiceId(patch.ttsDefaultVoice)) {
    updates.ttsDefaultVoice = patch.ttsDefaultVoice;
  }
  if (typeof patch.ttsSpeed === 'number' && Number.isFinite(patch.ttsSpeed)) {
    updates.ttsSpeed = Math.min(2.0, Math.max(0.5, Number(patch.ttsSpeed.toFixed(2))));
  }
  if (typeof patch.ttsPitch === 'number' && Number.isFinite(patch.ttsPitch)) {
    updates.ttsPitch = Math.min(1.5, Math.max(0.5, Number(patch.ttsPitch.toFixed(2))));
  }
  if (patch.ttsModelVoices && typeof patch.ttsModelVoices === 'object') {
    updates.ttsModelVoices = sanitizeTtsModelVoicesMap(patch.ttsModelVoices);
  }
  if (typeof patch.preferredModelProfile === 'string' && patch.preferredModelProfile.trim()) {
    updates.preferredModelProfile = patch.preferredModelProfile.trim().slice(0, MAX_MODEL_LEN);
  }

  try {
    await updateDoc(userRef, updates);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export function subscribeToUserMemories(
  uid: string,
  onUpdate: (memories: UserMemory[]) => void,
  onError?: (err: unknown) => void
): () => void {
  const safeUid = sanitizeId(uid);
  const path = `users/${safeUid}/memories`;
  const q = query(
    collection(db, 'users', safeUid, 'memories'),
    where('userId', '==', safeUid),
    limit(200)
  );

  return onSnapshot(
    q,
    (snapshot) => {
      const items: UserMemory[] = [];
      snapshot.docs.forEach((docSnap) => {
        const d = docSnap.data();
        const rawCategory = typeof d.category === 'string' ? d.category : 'Other';
        const category: MemoryCategory = (VALID_MEMORY_CATEGORIES as readonly string[]).includes(
          rawCategory
        )
          ? (rawCategory as MemoryCategory)
          : 'Other';
        const memoryContent = typeof d.memoryContent === 'string' ? d.memoryContent.trim() : '';
        if (!memoryContent) return;

        items.push({
          memoryId: typeof d.memoryId === 'string' && d.memoryId.trim() ? d.memoryId : docSnap.id,
          userId: typeof d.userId === 'string' ? d.userId : safeUid,
          category,
          memoryKey:
            typeof d.memoryKey === 'string' && d.memoryKey.trim()
              ? d.memoryKey
              : `${category.toLowerCase()}.${docSnap.id}`,
          memoryContent,
          sourceConversationId:
            typeof d.sourceConversationId === 'string' ? d.sourceConversationId : '',
          importance:
            typeof d.importance === 'number' && Number.isFinite(d.importance)
              ? Math.min(5, Math.max(1, Math.round(d.importance)))
              : 3,
          status: d.status === 'archived' ? 'archived' : 'active',
          createdAt: toEpochMs(d.createdAt),
          updatedAt: toEpochMs(d.updatedAt),
        });
      });

      items.sort((a, b) => b.updatedAt - a.updatedAt);
      onUpdate(items);
    },
    (error) => {
      if (onError) onError(error);
      // Do not crash the UI if memories listener encounters a transient network error
      console.error(`Firestore memory listener error at ${path}:`, error);
    }
  );
}

export async function deleteAllUserMemoriesFromFirestore(uid: string): Promise<void> {
  const safeUid = sanitizeId(uid);
  const path = `users/${safeUid}/memories`;

  try {
    const snap = await getDocs(
      query(collection(db, 'users', safeUid, 'memories'), where('userId', '==', safeUid))
    );
    if (snap.empty) return;
    const batch = writeBatch(db);
    snap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export function subscribeToUserConversations(
  uid: string,
  maxCount: number,
  onUpdate: (conversations: Conversation[]) => void,
  onError?: (err: unknown) => void
): () => void {
  const safeUid = sanitizeId(uid);
  const path = 'conversations';
  const q = query(
    collection(db, 'conversations'),
    where('userId', '==', safeUid),
    limit(maxCount)
  );

  return onSnapshot(
    q,
    (snapshot) => {
      const items: Conversation[] = snapshot.docs.map((docSnap) => {
        const d = docSnap.data();
        return {
          id: docSnap.id,
          userId: typeof d.userId === 'string' ? d.userId : safeUid,
          title: typeof d.title === 'string' && d.title.trim() ? d.title : 'New Chat',
          isAutoTitled: Boolean(d.isAutoTitled),
          isPinned: Boolean(d.isPinned),
          searchSnippet: typeof d.searchSnippet === 'string' ? d.searchSnippet : '',
          messageCount: typeof d.messageCount === 'number' ? d.messageCount : 0,
          messages: [],
          createdAt: toEpochMs(d.createdAt),
          updatedAt: toEpochMs(d.updatedAt),
        };
      });
      items.sort((a, b) => b.updatedAt - a.updatedAt);
      onUpdate(items);
    },
    (error) => {
      if (onError) onError(error);
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );
}

export function subscribeToConversationMessages(
  uid: string,
  conversationId: string,
  onUpdate: (messages: ChatMessage[]) => void
): () => void {
  const safeUid = sanitizeId(uid);
  const safeConvId = sanitizeId(conversationId);
  const path = `conversations/${safeConvId}/messages`;

  const q = query(
    collection(db, 'conversations', safeConvId, 'messages'),
    where('userId', '==', safeUid),
    limit(500)
  );

  return onSnapshot(
    q,
    (snapshot) => {
      const items: Array<ChatMessage & { orderKey: number }> = snapshot.docs.map((docSnap) => {
        const d = docSnap.data();
        const createdAt = toEpochMs(d.createdAt, typeof d.createdAtOrder === 'number' ? d.createdAtOrder : Date.now());
        const orderKey =
          typeof d.createdAtOrder === 'number' && Number.isFinite(d.createdAtOrder)
            ? d.createdAtOrder
            : createdAt;
        const feedback: MessageFeedback =
          d.feedback === 'up' || d.feedback === 'down' ? d.feedback : null;

        return {
          id: docSnap.id,
          role: d.role === 'assistant' ? 'assistant' : 'user',
          content: typeof d.content === 'string' ? d.content : '',
          createdAt,
          feedback,
          model: typeof d.model === 'string' ? d.model : 'gemini',
          isStreaming: false,
          orderKey,
        };
      });

      items.sort((a, b) => a.orderKey - b.orderKey);
      onUpdate(items.map(({ orderKey: _orderKey, ...msg }) => msg));
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );
}

export async function createFirestoreConversation(
  uid: string,
  conversationId: string,
  initialTitle: string
): Promise<void> {
  const safeUid = sanitizeId(uid);
  const safeConvId = sanitizeId(conversationId);
  const path = `conversations/${safeConvId}`;
  const title = (initialTitle.trim() || 'New Chat').slice(0, MAX_TITLE_LEN);

  try {
    await setDoc(doc(db, 'conversations', safeConvId), {
      userId: safeUid,
      title,
      isAutoTitled: false,
      isPinned: false,
      searchSnippet: '',
      messageCount: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function saveFirestoreMessage(params: {
  uid: string;
  conversationId: string;
  messageId: string;
  role: 'user' | 'assistant';
  content: string;
  createdAtOrder: number;
  model?: string;
  newMessageCount?: number;
}): Promise<void> {
  const safeUid = sanitizeId(params.uid);
  const safeConvId = sanitizeId(params.conversationId);
  const safeMsgId = sanitizeId(params.messageId);
  const content = params.content.trim().slice(0, MAX_MESSAGE_CONTENT_LEN);
  if (!content) return;

  const msgPath = `conversations/${safeConvId}/messages/${safeMsgId}`;
  const model = (params.model?.trim() || 'gemini').slice(0, MAX_MODEL_LEN);

  try {
    await setDoc(doc(db, 'conversations', safeConvId, 'messages', safeMsgId), {
      conversationId: safeConvId,
      userId: safeUid,
      role: params.role,
      content,
      feedback: 'none',
      model,
      createdAtOrder: Math.max(0, Math.floor(params.createdAtOrder)),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, msgPath);
  }

  const convPath = `conversations/${safeConvId}`;
  const snippet = content.replace(/\s+/g, ' ').trim().slice(0, 800);
  const convUpdates: Record<string, unknown> = {
    updatedAt: serverTimestamp(),
    searchSnippet: snippet,
  };
  if (typeof params.newMessageCount === 'number' && params.newMessageCount >= 0) {
    convUpdates.messageCount = Math.min(10000, Math.floor(params.newMessageCount));
  }

  try {
    await updateDoc(doc(db, 'conversations', safeConvId), convUpdates);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, convPath);
  }
}

export async function updateFirestoreConversationTitle(
  conversationId: string,
  title: string,
  isAutoTitled = true
): Promise<void> {
  const safeConvId = sanitizeId(conversationId);
  const path = `conversations/${safeConvId}`;
  const cleanTitle = (title.trim() || 'New Chat').slice(0, MAX_TITLE_LEN);

  try {
    await updateDoc(doc(db, 'conversations', safeConvId), {
      title: cleanTitle,
      isAutoTitled,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateFirestoreConversationPin(
  conversationId: string,
  isPinned: boolean
): Promise<void> {
  const safeConvId = sanitizeId(conversationId);
  const path = `conversations/${safeConvId}`;

  try {
    await updateDoc(doc(db, 'conversations', safeConvId), {
      isPinned: Boolean(isPinned),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateFirestoreMessageFeedback(
  conversationId: string,
  messageId: string,
  feedback: MessageFeedback
): Promise<void> {
  const safeConvId = sanitizeId(conversationId);
  const safeMsgId = sanitizeId(messageId);
  const path = `conversations/${safeConvId}/messages/${safeMsgId}`;

  try {
    await updateDoc(doc(db, 'conversations', safeConvId, 'messages', safeMsgId), {
      feedback: feedback === 'up' || feedback === 'down' ? feedback : 'none',
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateFirestoreMessageContent(
  conversationId: string,
  messageId: string,
  content: string
): Promise<void> {
  const safeConvId = sanitizeId(conversationId);
  const safeMsgId = sanitizeId(messageId);
  const path = `conversations/${safeConvId}/messages/${safeMsgId}`;
  const cleanContent = content.trim().slice(0, MAX_MESSAGE_CONTENT_LEN);
  if (!cleanContent) return;

  try {
    await updateDoc(doc(db, 'conversations', safeConvId, 'messages', safeMsgId), {
      content: cleanContent,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteFirestoreMessagesByIds(
  conversationId: string,
  messageIds: string[]
): Promise<void> {
  if (messageIds.length === 0) return;
  const safeConvId = sanitizeId(conversationId);

  for (const rawId of messageIds) {
    const safeMsgId = sanitizeId(rawId);
    const path = `conversations/${safeConvId}/messages/${safeMsgId}`;
    try {
      await deleteDoc(doc(db, 'conversations', safeConvId, 'messages', safeMsgId));
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, path);
    }
  }
}

export async function saveFirestoreAttachmentMetadata(params: {
  uid: string;
  conversationId: string;
  messageId: string;
  attachmentId: string;
  fileName: string;
  fileType: string;
  category: 'image' | 'video' | 'document' | 'audio';
  fileSize: number;
  storageRef: string;
  processingStatus: 'ready' | 'processing' | 'error';
  summaryPreview: string;
}): Promise<void> {
  const safeUid = sanitizeId(params.uid);
  const safeConvId = sanitizeId(params.conversationId);
  const safeMsgId = sanitizeId(params.messageId);
  const safeAttId = sanitizeId(params.attachmentId);
  const path = `conversations/${safeConvId}/attachments/${safeAttId}`;

  try {
    await setDoc(doc(db, 'conversations', safeConvId, 'attachments', safeAttId), {
      conversationId: safeConvId,
      messageId: safeMsgId,
      userId: safeUid,
      fileName: (params.fileName.trim() || 'attachment').slice(0, 180),
      fileType: (params.fileType.trim() || 'application/octet-stream').slice(0, 120),
      category: params.category,
      fileSize: Math.max(1, Math.min(62914560, Math.floor(params.fileSize))),
      storageRef: (params.storageRef.trim() || `private://${safeUid}/${safeAttId}`).slice(
        0,
        200
      ),
      processingStatus: params.processingStatus,
      summaryPreview: (params.summaryPreview || '').slice(0, 500),
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export function subscribeToConversationAttachments(
  uid: string,
  conversationId: string,
  onUpdate: (attachmentsByMessageId: Record<string, MessageAttachmentSummary[]>) => void
): () => void {
  const safeUid = sanitizeId(uid);
  const safeConvId = sanitizeId(conversationId);
  const path = `conversations/${safeConvId}/attachments`;

  const q = query(
    collection(db, 'conversations', safeConvId, 'attachments'),
    where('userId', '==', safeUid),
    limit(150)
  );

  return onSnapshot(
    q,
    (snapshot) => {
      const grouped: Record<string, MessageAttachmentSummary[]> = {};
      snapshot.docs.forEach((docSnap) => {
        const d = docSnap.data();
        const messageId = typeof d.messageId === 'string' ? d.messageId : '';
        if (!messageId) return;
        const rawCategory = d.category;
        const category: AttachmentCategory =
          rawCategory === 'image' ||
          rawCategory === 'video' ||
          rawCategory === 'document' ||
          rawCategory === 'audio'
            ? rawCategory
            : 'document';
        const rawStatus = d.processingStatus;
        const processingStatus: 'ready' | 'processing' | 'error' =
          rawStatus === 'ready' || rawStatus === 'processing' || rawStatus === 'error'
            ? rawStatus
            : 'ready';

        const summary: MessageAttachmentSummary = {
          attachmentId: docSnap.id,
          messageId,
          fileName: typeof d.fileName === 'string' ? d.fileName : 'attachment',
          fileType: typeof d.fileType === 'string' ? d.fileType : 'application/octet-stream',
          category,
          fileSize: typeof d.fileSize === 'number' ? d.fileSize : 0,
          storageRef: typeof d.storageRef === 'string' ? d.storageRef : '',
          processingStatus,
          summaryPreview: typeof d.summaryPreview === 'string' ? d.summaryPreview : '',
          createdAt: toEpochMs(d.createdAt),
        };

        if (!grouped[messageId]) {
          grouped[messageId] = [];
        }
        grouped[messageId].push(summary);
      });

      onUpdate(grouped);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );
}

export async function deleteFirestoreConversation(
  uid: string,
  conversationId: string
): Promise<void> {
  const safeUid = sanitizeId(uid);
  const safeConvId = sanitizeId(conversationId);
  const messagesPath = `conversations/${safeConvId}/messages`;

  try {
    const msgSnap = await getDocs(
      query(
        collection(db, 'conversations', safeConvId, 'messages'),
        where('userId', '==', safeUid)
      )
    );
    const attSnap = await getDocs(
      query(
        collection(db, 'conversations', safeConvId, 'attachments'),
        where('userId', '==', safeUid)
      )
    );
    const batch = writeBatch(db);
    msgSnap.docs.forEach((d) => batch.delete(d.ref));
    attSnap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, messagesPath);
  }

  const convPath = `conversations/${safeConvId}`;
  try {
    await deleteDoc(doc(db, 'conversations', safeConvId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, convPath);
  }
}

export async function deleteAllUserConversations(uid: string): Promise<void> {
  const safeUid = sanitizeId(uid);
  const path = 'conversations';

  let convDocs;
  try {
    const snap = await getDocs(
      query(collection(db, 'conversations'), where('userId', '==', safeUid))
    );
    convDocs = snap.docs;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }

  for (const convDoc of convDocs) {
    await deleteFirestoreConversation(safeUid, convDoc.id);
  }
}

export async function deleteUserAccountData(uid: string): Promise<void> {
  const safeUid = sanitizeId(uid);
  await deleteAllUserConversations(safeUid);
  await deleteAllUserMemoriesFromFirestore(safeUid);

  const userPath = `users/${safeUid}`;
  try {
    await deleteDoc(doc(db, 'users', safeUid));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, userPath);
  }
}

export async function fetchAllUserConversationsWithMessages(
  uid: string
): Promise<Conversation[]> {
  const safeUid = sanitizeId(uid);
  let convDocs;
  try {
    const snap = await getDocs(
      query(collection(db, 'conversations'), where('userId', '==', safeUid))
    );
    convDocs = snap.docs;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'conversations');
  }

  const result: Conversation[] = [];
  for (const convDoc of convDocs) {
    const d = convDoc.data();
    const convId = convDoc.id;
    let messages: ChatMessage[] = [];
    try {
      const msgSnap = await getDocs(
        query(
          collection(db, 'conversations', convId, 'messages'),
          where('userId', '==', safeUid),
          orderBy('createdAtOrder', 'asc')
        )
      );
      messages = msgSnap.docs.map((mDoc) => {
        const md = mDoc.data();
        return {
          id: mDoc.id,
          role: md.role === 'assistant' ? 'assistant' : 'user',
          content: typeof md.content === 'string' ? md.content : '',
          createdAt: toEpochMs(md.createdAt),
          feedback: md.feedback === 'up' || md.feedback === 'down' ? md.feedback : null,
          model: typeof md.model === 'string' ? md.model : 'gemini',
        };
      });
    } catch {
      messages = [];
    }

    result.push({
      id: convId,
      userId: safeUid,
      title: typeof d.title === 'string' ? d.title : 'New Chat',
      isAutoTitled: Boolean(d.isAutoTitled),
      isPinned: Boolean(d.isPinned),
      searchSnippet: typeof d.searchSnippet === 'string' ? d.searchSnippet : '',
      messageCount: messages.length,
      messages,
      createdAt: toEpochMs(d.createdAt),
      updatedAt: toEpochMs(d.updatedAt),
    });
  }

  result.sort((a, b) => b.updatedAt - a.updatedAt);
  return result;
}

export async function fetchAdminDatabaseMetrics(): Promise<{
  totalUsers: number;
  dailyActiveUsers: number;
  totalConversations: number;
}> {
  const now = Date.now();
  const oneDayAgo = now - 24 * 60 * 60 * 1000;

  let totalUsers = 0;
  let dailyActiveUsers = 0;
  try {
    const usersSnap = await getDocs(collection(db, 'users'));
    totalUsers = usersSnap.size;
    usersSnap.docs.forEach((docSnap) => {
      const d = docSnap.data();
      const lastActive = toEpochMs(d.lastActiveAt, toEpochMs(d.updatedAt, 0));
      if (lastActive >= oneDayAgo) {
        dailyActiveUsers += 1;
      }
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'users');
  }

  let totalConversations = 0;
  try {
    const convSnap = await getDocs(collection(db, 'conversations'));
    totalConversations = convSnap.size;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'conversations');
  }

  return {
    totalUsers,
    dailyActiveUsers,
    totalConversations,
  };
}

const ADMIN_QUOTA_POLICY_DOC_ID = 'aiQuotaPolicy';

export async function loadAdminQuotaPolicyFromFirestore(): Promise<Partial<AdminQuotaConfig> | null> {
  const path = `adminSettings/${ADMIN_QUOTA_POLICY_DOC_ID}`;
  try {
    const snap = await getDoc(doc(db, 'adminSettings', ADMIN_QUOTA_POLICY_DOC_ID));
    if (!snap.exists()) return null;
    const d = snap.data();
    return {
      aiGenerationEnabled:
        typeof d.aiGenerationEnabled === 'boolean' ? d.aiGenerationEnabled : undefined,
      model: 'gemini-3.5-flash-lite',
      maxRequestsPerUserTotal:
        typeof d.maxRequestsPerUserTotal === 'number' ? d.maxRequestsPerUserTotal : undefined,
      requestsPerMinutePerUser:
        typeof d.requestsPerMinutePerUser === 'number' ? d.requestsPerMinutePerUser : undefined,
      requestsPerDayPerUser:
        typeof d.requestsPerDayPerUser === 'number' ? d.requestsPerDayPerUser : undefined,
      requestsPerMinutePerIp:
        typeof d.requestsPerMinutePerIp === 'number' ? d.requestsPerMinutePerIp : undefined,
      maxInputTokens: typeof d.maxInputTokens === 'number' ? d.maxInputTokens : undefined,
      maxOutputTokens: typeof d.maxOutputTokens === 'number' ? d.maxOutputTokens : undefined,
      maxConcurrentRequestsPerUser:
        typeof d.maxConcurrentRequestsPerUser === 'number'
          ? d.maxConcurrentRequestsPerUser
          : undefined,
      projectRpmLimit: typeof d.projectRpmLimit === 'number' ? d.projectRpmLimit : undefined,
      projectRpdLimit: typeof d.projectRpdLimit === 'number' ? d.projectRpdLimit : undefined,
      projectTpmLimit: typeof d.projectTpmLimit === 'number' ? d.projectTpmLimit : undefined,
      projectTpdLimit: typeof d.projectTpdLimit === 'number' ? d.projectTpdLimit : undefined,
      maxConcurrentRequestsProject:
        typeof d.maxConcurrentRequestsProject === 'number'
          ? d.maxConcurrentRequestsProject
          : undefined,
      projectDailyTokenCeiling:
        typeof d.projectDailyTokenCeiling === 'number' ? d.projectDailyTokenCeiling : undefined,
      projectMonthlyTokenCeiling:
        typeof d.projectMonthlyTokenCeiling === 'number'
          ? d.projectMonthlyTokenCeiling
          : undefined,
      fairUsePolicy:
        d.fairUsePolicy === 'generous' ||
        d.fairUsePolicy === 'balanced' ||
        d.fairUsePolicy === 'strict'
          ? d.fairUsePolicy
          : undefined,
      alertsEnabled: typeof d.alertsEnabled === 'boolean' ? d.alertsEnabled : undefined,
      alertThresholdPct:
        typeof d.alertThresholdPct === 'number' ? d.alertThresholdPct : undefined,
      abuseDetectionEnabled:
        typeof d.abuseDetectionEnabled === 'boolean' ? d.abuseDetectionEnabled : undefined,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function saveAdminQuotaPolicyToFirestore(
  adminUid: string,
  config: AdminQuotaConfig
): Promise<void> {
  const safeUid = sanitizeId(adminUid);
  const path = `adminSettings/${ADMIN_QUOTA_POLICY_DOC_ID}`;

  try {
    await setDoc(doc(db, 'adminSettings', ADMIN_QUOTA_POLICY_DOC_ID), {
      aiGenerationEnabled: Boolean(config.aiGenerationEnabled),
      model: 'gemini-3.5-flash-lite',
      maxRequestsPerUserTotal: Math.min(10000000, Math.max(100, Math.round(config.maxRequestsPerUserTotal))),
      requestsPerMinutePerUser: Math.min(500, Math.max(5, Math.round(config.requestsPerMinutePerUser))),
      requestsPerDayPerUser: Math.min(100000, Math.max(50, Math.round(config.requestsPerDayPerUser))),
      requestsPerMinutePerIp: Math.min(1000, Math.max(10, Math.round(config.requestsPerMinutePerIp))),
      maxInputTokens: Math.min(2000000, Math.max(8000, Math.round(config.maxInputTokens))),
      maxOutputTokens: Math.min(131072, Math.max(1024, Math.round(config.maxOutputTokens))),
      maxConcurrentRequestsPerUser: Math.min(
        20,
        Math.max(1, Math.round(config.maxConcurrentRequestsPerUser))
      ),
      projectRpmLimit: Math.min(100000, Math.max(10, Math.round(config.projectRpmLimit))),
      projectRpdLimit: Math.min(10000000, Math.max(200, Math.round(config.projectRpdLimit))),
      projectTpmLimit: Math.min(500000000, Math.max(100000, Math.round(config.projectTpmLimit))),
      projectTpdLimit: Math.min(50000000000, Math.max(1000000, Math.round(config.projectTpdLimit))),
      maxConcurrentRequestsProject: Math.min(
        250,
        Math.max(2, Math.round(config.maxConcurrentRequestsProject))
      ),
      projectDailyTokenCeiling: Math.min(
        50000000000,
        Math.max(500000, Math.round(config.projectDailyTokenCeiling))
      ),
      projectMonthlyTokenCeiling: Math.min(
        500000000000,
        Math.max(5000000, Math.round(config.projectMonthlyTokenCeiling))
      ),
      fairUsePolicy:
        config.fairUsePolicy === 'balanced' || config.fairUsePolicy === 'strict'
          ? config.fairUsePolicy
          : 'generous',
      alertsEnabled: Boolean(config.alertsEnabled),
      alertThresholdPct: Math.min(99, Math.max(50, Math.round(config.alertThresholdPct))),
      abuseDetectionEnabled: Boolean(config.abuseDetectionEnabled),
      updatedByUid: safeUid,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}
