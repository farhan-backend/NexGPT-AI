import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { checkMemorySafety, normalizeMemoryKey } from './safetyFilter.ts';
import type {
  MemoryCandidate,
  MemoryCategory,
  MemoryStatus,
  UserMemoryRecord,
} from './types.ts';
import { VALID_MEMORY_CATEGORIES } from './types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const CACHE_TTL_MS = 30_000;
const MAX_CACHED_USERS = 500;

interface FirebaseRestConfig {
  projectId: string;
  databaseId: string;
}

function loadFirebaseRestConfig(): FirebaseRestConfig | null {
  try {
    const configPath = path.resolve(__dirname, '..', '..', 'firebase-applet-config.json');
    if (!fs.existsSync(configPath)) return null;
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as {
      projectId?: string;
      firestoreDatabaseId?: string;
    };
    if (
      typeof raw.projectId !== 'string' ||
      !raw.projectId.trim() ||
      raw.projectId === 'remixed-project-id'
    ) {
      return null;
    }
    const dbId =
      typeof raw.firestoreDatabaseId === 'string' && raw.firestoreDatabaseId.trim()
        ? raw.firestoreDatabaseId.trim()
        : '(default)';
    return {
      projectId: raw.projectId.trim(),
      databaseId: dbId,
    };
  } catch {
    return null;
  }
}

const FIREBASE_REST_CONFIG = loadFirebaseRestConfig();

function getFirestoreBaseUrl(): string | null {
  if (!FIREBASE_REST_CONFIG) return null;
  const { projectId, databaseId } = FIREBASE_REST_CONFIG;
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    projectId
  )}/databases/${encodeURIComponent(databaseId)}/documents`;
}

function getDocumentResourceName(relativePath: string): string | null {
  if (!FIREBASE_REST_CONFIG) return null;
  const { projectId, databaseId } = FIREBASE_REST_CONFIG;
  return `projects/${projectId}/databases/${databaseId}/documents/${relativePath}`;
}

interface FirestoreValue {
  stringValue?: string;
  integerValue?: string;
  booleanValue?: boolean;
  timestampValue?: string;
}

interface FirestoreDocument {
  name?: string;
  fields?: Record<string, FirestoreValue>;
}

function parseTimestampMs(val?: FirestoreValue): number {
  if (val?.timestampValue) {
    const ms = Date.parse(val.timestampValue);
    if (Number.isFinite(ms)) return ms;
  }
  return Date.now();
}

function parseCategory(raw?: string): MemoryCategory {
  if (raw && (VALID_MEMORY_CATEGORIES as readonly string[]).includes(raw)) {
    return raw as MemoryCategory;
  }
  return 'Other';
}

function parseStatus(raw?: string): MemoryStatus {
  return raw === 'archived' ? 'archived' : 'active';
}

function parseMemoryDoc(doc: FirestoreDocument, expectedUid: string): UserMemoryRecord | null {
  if (!doc.fields || !doc.name) return null;
  const f = doc.fields;
  const docId = doc.name.split('/').pop() || '';
  const memoryId = (f.memoryId?.stringValue || docId).trim();
  const userId = (f.userId?.stringValue || '').trim();
  const memoryContent = (f.memoryContent?.stringValue || '').trim();

  // Strict zero-trust account isolation check
  if (!memoryId || !memoryContent || userId !== expectedUid) {
    return null;
  }

  const category = parseCategory(f.category?.stringValue);
  const memoryKey = normalizeMemoryKey(
    f.memoryKey?.stringValue || `${category.toLowerCase()}.${memoryId}`,
    category
  );
  const rawImportance = Number.parseInt(f.importance?.integerValue || '3', 10);
  const importance = Number.isFinite(rawImportance)
    ? Math.min(5, Math.max(1, rawImportance))
    : 3;

  return {
    memoryId,
    userId,
    category,
    memoryKey,
    memoryContent,
    sourceConversationId: (f.sourceConversationId?.stringValue || '').trim(),
    importance,
    status: parseStatus(f.status?.stringValue),
    createdAt: parseTimestampMs(f.createdAt),
    updatedAt: parseTimestampMs(f.updatedAt),
  };
}

function generateMemoryId(): string {
  return `mem_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

// Strict per-UID isolated cache (never shared across accounts, evicted on every mutation)
interface CachedUserMemoryState {
  memories: UserMemoryRecord[];
  memoryEnabled: boolean;
  fetchedAt: number;
}

const userMemoryCache = new Map<string, CachedUserMemoryState>();

export function invalidateUserMemoryCache(uid: string): void {
  userMemoryCache.delete(uid);
}

function setCachedState(uid: string, state: CachedUserMemoryState): void {
  userMemoryCache.set(uid, state);
  if (userMemoryCache.size > MAX_CACHED_USERS) {
    const now = Date.now();
    for (const [k, v] of userMemoryCache.entries()) {
      if (now - v.fetchedAt > CACHE_TTL_MS) {
        userMemoryCache.delete(k);
      }
    }
    if (userMemoryCache.size > MAX_CACHED_USERS) {
      const oldestKey = userMemoryCache.keys().next().value;
      if (oldestKey) userMemoryCache.delete(oldestKey);
    }
  }
}

export function isFirestoreMemoryConfigured(): boolean {
  return Boolean(FIREBASE_REST_CONFIG);
}

/**
 * Fetches the authenticated user's `memoryEnabled` flag from `/users/{uid}` in Cloud Firestore.
 * Defaults to `true` when the field has not been explicitly set yet.
 */
export async function fetchUserMemoryEnabled(uid: string, idToken: string): Promise<boolean> {
  if (!SAFE_ID_RE.test(uid)) return true;
  const baseUrl = getFirestoreBaseUrl();
  if (!baseUrl) return true;

  try {
    const resp = await fetch(`${baseUrl}/users/${encodeURIComponent(uid)}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${idToken}`,
      },
    });
    if (!resp.ok) {
      return true;
    }
    const doc = (await resp.json()) as FirestoreDocument;
    if (doc.fields && typeof doc.fields.memoryEnabled?.booleanValue === 'boolean') {
      return doc.fields.memoryEnabled.booleanValue;
    }
    return true;
  } catch {
    return true;
  }
}

/**
 * Updates `memoryEnabled` on `/users/{uid}` in Cloud Firestore using server timestamps.
 */
export async function setUserMemoryEnabledInFirestore(
  uid: string,
  idToken: string,
  enabled: boolean
): Promise<boolean> {
  if (!SAFE_ID_RE.test(uid)) {
    throw new Error('Invalid authenticated user identifier.');
  }
  const baseUrl = getFirestoreBaseUrl();
  const docName = getDocumentResourceName(`users/${uid}`);
  if (!baseUrl || !docName) {
    throw new Error('Firestore memory database is not configured.');
  }

  const resp = await fetch(`${baseUrl}:commit`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      writes: [
        {
          update: {
            name: docName,
            fields: {
              memoryEnabled: { booleanValue: Boolean(enabled) },
            },
          },
          updateMask: {
            fieldPaths: ['memoryEnabled'],
          },
          updateTransforms: [
            { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
            { fieldPath: 'lastActiveAt', setToServerValue: 'REQUEST_TIME' },
          ],
          currentDocument: { exists: true },
        },
      ],
    }),
  });

  if (!resp.ok) {
    const detail = await resp.text().catch(() => '');
    throw new Error(`Could not update memory setting (${resp.status}): ${detail.slice(0, 180)}`);
  }

  invalidateUserMemoryCache(uid);
  return Boolean(enabled);
}

/**
 * Lists all persistent memories for the authenticated user from Cloud Firestore
 * using a hardened structuredQuery (`where userId == uid`) that complies with
 * our zero-trust Firestore `allow list` rules.
 */
export async function listUserMemoriesFromFirestore(
  uid: string,
  idToken: string,
  options?: { bypassCache?: boolean }
): Promise<{ memories: UserMemoryRecord[]; memoryEnabled: boolean }> {
  if (!SAFE_ID_RE.test(uid)) {
    throw new Error('Invalid authenticated user identifier.');
  }

  if (!options?.bypassCache) {
    const cached = userMemoryCache.get(uid);
    if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
      return {
        memories: cached.memories.map((m) => ({ ...m })),
        memoryEnabled: cached.memoryEnabled,
      };
    }
  }

  const baseUrl = getFirestoreBaseUrl();
  if (!baseUrl) {
    return { memories: [], memoryEnabled: true };
  }

  const [memoryEnabled, queryResp] = await Promise.all([
    fetchUserMemoryEnabled(uid, idToken),
    fetch(`${baseUrl}/users/${encodeURIComponent(uid)}:runQuery`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${idToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: 'memories' }],
          where: {
            fieldFilter: {
              field: { fieldPath: 'userId' },
              op: 'EQUAL',
              value: { stringValue: uid },
            },
          },
          limit: 200,
        },
      }),
    }),
  ]);

  if (!queryResp.ok) {
    // If the user profile/subcollection doesn't exist yet or returned 404, return empty cleanly
    if (queryResp.status === 404) {
      return { memories: [], memoryEnabled };
    }
    const detail = await queryResp.text().catch(() => '');
    throw new Error(`Failed to load user memories (${queryResp.status}): ${detail.slice(0, 180)}`);
  }

  const rows = (await queryResp.json()) as Array<{ document?: FirestoreDocument }>;
  const memories: UserMemoryRecord[] = [];
  for (const row of rows) {
    if (!row.document) continue;
    const parsed = parseMemoryDoc(row.document, uid);
    if (parsed) {
      memories.push(parsed);
    }
  }

  memories.sort((a, b) => b.updatedAt - a.updatedAt);

  setCachedState(uid, {
    memories,
    memoryEnabled,
    fetchedAt: Date.now(),
  });

  return {
    memories: memories.map((m) => ({ ...m })),
    memoryEnabled,
  };
}

/**
 * Creates a brand-new persistent memory document at `/users/{uid}/memories/{memoryId}`.
 */
export async function createUserMemoryInFirestore(
  uid: string,
  idToken: string,
  candidate: MemoryCandidate
): Promise<UserMemoryRecord> {
  if (!SAFE_ID_RE.test(uid)) {
    throw new Error('Invalid authenticated user identifier.');
  }
  const baseUrl = getFirestoreBaseUrl();
  if (!baseUrl) {
    throw new Error('Firestore memory database is not configured.');
  }

  const category = parseCategory(candidate.category);
  const memoryKey = normalizeMemoryKey(candidate.memoryKey || '', category);
  const safety = checkMemorySafety(candidate.memoryContent, { memoryKey, category });
  if (!safety.allowed) {
    throw new Error(safety.reason || 'Memory entry was rejected by safety policy.');
  }

  const memoryId = generateMemoryId();
  const docName = getDocumentResourceName(`users/${uid}/memories/${memoryId}`);
  if (!docName) {
    throw new Error('Firestore document path could not be constructed.');
  }

  const safeConvId =
    candidate.sourceConversationId && SAFE_ID_RE.test(candidate.sourceConversationId)
      ? candidate.sourceConversationId
      : '';
  const importance = Math.min(5, Math.max(1, Math.round(candidate.importance || 3)));

  const resp = await fetch(`${baseUrl}:commit`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      writes: [
        {
          update: {
            name: docName,
            fields: {
              memoryId: { stringValue: memoryId },
              userId: { stringValue: uid },
              category: { stringValue: category },
              memoryKey: { stringValue: memoryKey },
              memoryContent: { stringValue: safety.sanitizedContent },
              sourceConversationId: { stringValue: safeConvId },
              importance: { integerValue: String(importance) },
              status: { stringValue: 'active' },
            },
          },
          updateTransforms: [
            { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
            { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
          ],
          currentDocument: { exists: false },
        },
      ],
    }),
  });

  if (!resp.ok) {
    const detail = await resp.text().catch(() => '');
    throw new Error(`Could not save memory (${resp.status}): ${detail.slice(0, 180)}`);
  }

  invalidateUserMemoryCache(uid);
  const now = Date.now();
  return {
    memoryId,
    userId: uid,
    category,
    memoryKey,
    memoryContent: safety.sanitizedContent,
    sourceConversationId: safeConvId,
    importance,
    status: 'active',
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Updates an existing persistent memory document in place, preserving `createdAt`
 * and updating `updatedAt` with Firestore server `REQUEST_TIME`.
 */
export async function updateUserMemoryInFirestore(
  uid: string,
  idToken: string,
  memoryId: string,
  patch: {
    category?: MemoryCategory;
    memoryKey?: string;
    memoryContent?: string;
    importance?: number;
    status?: MemoryStatus;
  }
): Promise<UserMemoryRecord | null> {
  if (!SAFE_ID_RE.test(uid) || !SAFE_ID_RE.test(memoryId)) {
    throw new Error('Invalid identifier.');
  }
  const baseUrl = getFirestoreBaseUrl();
  const docName = getDocumentResourceName(`users/${uid}/memories/${memoryId}`);
  if (!baseUrl || !docName) {
    throw new Error('Firestore memory database is not configured.');
  }

  const fields: Record<string, FirestoreValue> = {};
  const fieldPaths: string[] = [];

  const resolvedCategory = patch.category ? parseCategory(patch.category) : undefined;
  if (resolvedCategory) {
    fields.category = { stringValue: resolvedCategory };
    fieldPaths.push('category');
  }

  if (typeof patch.memoryKey === 'string' && patch.memoryKey.trim()) {
    const normKey = normalizeMemoryKey(patch.memoryKey, resolvedCategory || 'Other');
    fields.memoryKey = { stringValue: normKey };
    fieldPaths.push('memoryKey');
  }

  if (typeof patch.memoryContent === 'string') {
    const safety = checkMemorySafety(patch.memoryContent, {
      memoryKey: patch.memoryKey,
      category: resolvedCategory,
    });
    if (!safety.allowed) {
      throw new Error(safety.reason || 'Memory update rejected by safety policy.');
    }
    fields.memoryContent = { stringValue: safety.sanitizedContent };
    fieldPaths.push('memoryContent');
  }

  if (typeof patch.importance === 'number' && Number.isFinite(patch.importance)) {
    const clamped = Math.min(5, Math.max(1, Math.round(patch.importance)));
    fields.importance = { integerValue: String(clamped) };
    fieldPaths.push('importance');
  }

  if (patch.status === 'active' || patch.status === 'archived') {
    fields.status = { stringValue: patch.status };
    fieldPaths.push('status');
  }

  if (fieldPaths.length === 0) {
    return null;
  }

  const resp = await fetch(`${baseUrl}:commit`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      writes: [
        {
          update: {
            name: docName,
            fields,
          },
          updateMask: {
            fieldPaths,
          },
          updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
          currentDocument: { exists: true },
        },
      ],
    }),
  });

  if (!resp.ok) {
    const detail = await resp.text().catch(() => '');
    throw new Error(`Could not update memory (${resp.status}): ${detail.slice(0, 180)}`);
  }

  invalidateUserMemoryCache(uid);

  // Fetch updated doc cleanly so caller gets full accurate record
  const getResp = await fetch(
    `${baseUrl}/users/${encodeURIComponent(uid)}/memories/${encodeURIComponent(memoryId)}`,
    {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${idToken}`,
      },
    }
  );
  if (getResp.ok) {
    const doc = (await getResp.json()) as FirestoreDocument;
    return parseMemoryDoc(doc, uid);
  }
  return null;
}

/**
 * Permanently deletes a single memory document from Cloud Firestore and evicts cache.
 */
export async function deleteUserMemoryInFirestore(
  uid: string,
  idToken: string,
  memoryId: string
): Promise<boolean> {
  if (!SAFE_ID_RE.test(uid) || !SAFE_ID_RE.test(memoryId)) {
    throw new Error('Invalid identifier.');
  }
  const baseUrl = getFirestoreBaseUrl();
  if (!baseUrl) return false;

  const resp = await fetch(
    `${baseUrl}/users/${encodeURIComponent(uid)}/memories/${encodeURIComponent(memoryId)}`,
    {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${idToken}`,
      },
    }
  );

  invalidateUserMemoryCache(uid);
  if (resp.status === 404) return false;
  if (!resp.ok) {
    const detail = await resp.text().catch(() => '');
    throw new Error(`Could not delete memory (${resp.status}): ${detail.slice(0, 180)}`);
  }
  return true;
}

/**
 * Permanently deletes ALL personal memories belonging to the authenticated user.
 * Never deletes conversation history.
 */
export async function clearAllUserMemoriesInFirestore(
  uid: string,
  idToken: string
): Promise<number> {
  const { memories } = await listUserMemoriesFromFirestore(uid, idToken, { bypassCache: true });
  if (memories.length === 0) {
    invalidateUserMemoryCache(uid);
    return 0;
  }

  const baseUrl = getFirestoreBaseUrl();
  if (!baseUrl) return 0;

  // Batch deletes in chunks of 100
  let deletedCount = 0;
  for (let i = 0; i < memories.length; i += 100) {
    const chunk = memories.slice(i, i + 100);
    const writes = chunk
      .map((m) => getDocumentResourceName(`users/${uid}/memories/${m.memoryId}`))
      .filter((name): name is string => Boolean(name))
      .map((name) => ({ delete: name }));

    if (writes.length === 0) continue;

    const resp = await fetch(`${baseUrl}:commit`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${idToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ writes }),
    });
    if (!resp.ok) {
      const detail = await resp.text().catch(() => '');
      throw new Error(`Could not clear memories (${resp.status}): ${detail.slice(0, 180)}`);
    }
    deletedCount += writes.length;
  }

  invalidateUserMemoryCache(uid);
  return deletedCount;
}

function tokenizeForSimilarity(text: string): Set<string> {
  const stop = new Set([
    'the', 'is', 'am', 'are', 'my', 'user', 'users', 'their', 'a', 'an', 'to', 'of', 'in',
    'for', 'and', 'or', 'that', 'this', 'with', 'be', 'become', 'currently', 'prefers', 'prefer',
  ]);
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9\u0900-\u097f\u0600-\u06ff]+/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 2 && !stop.has(w))
  );
}

/**
 * Finds an existing memory that represents the same personal fact/slot so updates
 * overwrite outdated values cleanly instead of creating contradictory duplicates.
 */
export function findMatchingExistingMemory(
  existingMemories: UserMemoryRecord[],
  candidate: { memoryKey: string; category: MemoryCategory; memoryContent: string }
): UserMemoryRecord | null {
  const normKey = normalizeMemoryKey(candidate.memoryKey, candidate.category);

  // 1. Exact semantic slot key match (e.g., personal.name, personal.age, career.goal, preferences.response_length)
  const exactKeyMatch = existingMemories.find(
    (m) => m.status === 'active' && m.memoryKey === normKey
  );
  if (exactKeyMatch) {
    return exactKeyMatch;
  }

  // 2. Exact normalized text match
  const normText = candidate.memoryContent.toLowerCase().replace(/\s+/g, ' ').trim();
  const exactTextMatch = existingMemories.find(
    (m) =>
      m.status === 'active' &&
      m.memoryContent.toLowerCase().replace(/\s+/g, ' ').trim() === normText
  );
  if (exactTextMatch) {
    return exactTextMatch;
  }

  // 3. High lexical overlap within the same category (deduplicates near-identical memories)
  const candTokens = tokenizeForSimilarity(candidate.memoryContent);
  if (candTokens.size >= 2) {
    let bestMatch: UserMemoryRecord | null = null;
    let bestScore = 0;
    for (const mem of existingMemories) {
      if (mem.status !== 'active' || mem.category !== candidate.category) continue;
      const memTokens = tokenizeForSimilarity(mem.memoryContent);
      if (memTokens.size === 0) continue;
      let intersection = 0;
      for (const tok of candTokens) {
        if (memTokens.has(tok)) intersection += 1;
      }
      const union = new Set([...candTokens, ...memTokens]).size;
      const jaccard = union > 0 ? intersection / union : 0;
      if (jaccard >= 0.65 && jaccard > bestScore) {
        bestScore = jaccard;
        bestMatch = mem;
      }
    }
    if (bestMatch) return bestMatch;
  }

  return null;
}

/**
 * Smart deduplicated upsert: updates existing slot in place if present, otherwise creates a new memory.
 */
export async function upsertUserMemoryInFirestore(
  uid: string,
  idToken: string,
  candidate: MemoryCandidate,
  existingMemories?: UserMemoryRecord[]
): Promise<{
  action: 'created' | 'updated' | 'unchanged';
  memory: UserMemoryRecord;
  previousContent?: string;
}> {
  const currentList =
    existingMemories ?? (await listUserMemoriesFromFirestore(uid, idToken)).memories;

  const category = parseCategory(candidate.category);
  const memoryKey = normalizeMemoryKey(candidate.memoryKey || '', category);
  const safety = checkMemorySafety(candidate.memoryContent, { memoryKey, category });
  if (!safety.allowed) {
    throw new Error(safety.reason || 'Memory entry rejected by safety policy.');
  }

  const existing = findMatchingExistingMemory(currentList, {
    memoryKey,
    category,
    memoryContent: safety.sanitizedContent,
  });

  if (existing) {
    const prevClean = existing.memoryContent.trim();
    if (
      prevClean.toLowerCase() === safety.sanitizedContent.toLowerCase() &&
      existing.category === category
    ) {
      return {
        action: 'unchanged',
        memory: existing,
      };
    }

    const updated = await updateUserMemoryInFirestore(uid, idToken, existing.memoryId, {
      category,
      memoryKey,
      memoryContent: safety.sanitizedContent,
      importance: Math.max(existing.importance, candidate.importance || 3),
      status: 'active',
    });

    return {
      action: 'updated',
      memory: updated || {
        ...existing,
        category,
        memoryKey,
        memoryContent: safety.sanitizedContent,
        updatedAt: Date.now(),
      },
      previousContent: prevClean,
    };
  }

  const created = await createUserMemoryInFirestore(uid, idToken, {
    ...candidate,
    category,
    memoryKey,
    memoryContent: safety.sanitizedContent,
  });

  return {
    action: 'created',
    memory: created,
  };
}
