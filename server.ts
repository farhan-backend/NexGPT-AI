import 'dotenv/config';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { getApp, getApps, initializeApp as initializeAdminApp } from 'firebase-admin/app';
import { getAuth as getAdminAuth } from 'firebase-admin/auth';
import type { DecodedIdToken } from 'firebase-admin/auth';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { estimateTextTokens } from './server/ai/contextManager.ts';
import { getActiveAIProvider } from './server/ai/index.ts';
import { NEXGPT_AI_MODEL } from './server/ai/modelConfig.ts';
import { quotaManager } from './server/ai/quotaManager.ts';
import type { AdminQuotaConfig } from './server/ai/quotaManager.ts';
import {
  evaluateExclusiveAdmin,
  getAdminAuditLogs,
  recordAdminAuditEvent,
} from './server/auth/adminAccess.ts';
import { AIProviderError } from './server/ai/types.ts';
import type {
  ChatMessagePayload,
  GenerationMode,
  StreamCompletionStats,
} from './server/ai/types.ts';
import {
  createRequestId,
  getDiagnosticsSnapshot,
  incrementEndpointCounter,
  recordAttachmentOutcome,
  recordBackendError,
  recordStructuredRequestLog,
  toSafeUserId,
} from './server/diagnostics/logger.ts';
import { processConversationUrls } from './server/links/universalContentProcessor.ts';
import {
  MapsApiError,
  computeRoute,
  detectAndExecuteMapsIntent,
  geocodePlace,
  getClientMapsConfig,
  isGoogleMapsConfigured,
  reverseGeocodeCoords,
  searchPlaces,
} from './server/maps/googleMapsService.ts';
import type {
  MapTravelMode,
  UserLocationPoint,
} from './server/maps/googleMapsService.ts';
import {
  MAX_AUDIO_BYTES,
  MAX_DOCUMENT_BYTES,
  appendAttachmentChunkAndFinalize,
  cleanupUserAttachments,
  deleteStoredAttachment,
  loadStoredAttachment,
  processAndStoreAttachment,
  sweepExpiredAttachments,
} from './server/multimodal/processor.ts';
import {
  clearAllUserMemoriesInFirestore,
  deleteUserMemoryInFirestore,
  invalidateUserMemoryCache,
  listUserMemoriesFromFirestore,
  setUserMemoryEnabledInFirestore,
  updateUserMemoryInFirestore,
  upsertUserMemoryInFirestore,
} from './server/memory/firestoreMemoryStore.ts';
import { processTurnMemoryAndBuildContext } from './server/memory/memoryEngine.ts';
import { normalizeMemoryKey } from './server/memory/safetyFilter.ts';
import type { MemoryCategory, MemoryStatus } from './server/memory/types.ts';
import { VALID_MEMORY_CATEGORIES } from './server/memory/types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PRODUCTION = process.env.NODE_ENV === 'production';
const APP_VERSION = '4.1.0';
const SERVER_STARTED_AT = Date.now();

// Exclusive single-administrator enforcement lives in server/auth/adminAccess.ts
// (locked strictly to verified Google account mohammed.farhan0648@gmail.com).

const SERVICE_PAUSED_MESSAGE =
  'AI generation is temporarily paused for maintenance by the administrator. Please try again shortly.';

const MAX_MESSAGES_PER_REQUEST = 400;
const MAX_MESSAGE_LENGTH = 100_000;
const MAX_ATTACHMENTS_PER_MESSAGE = 10;
const REQUEST_TIMEOUT_MS = 150_000;
const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

function loadFirebaseProjectId(): string | null {
  try {
    const configPath = path.resolve(__dirname, 'firebase-applet-config.json');
    if (!fs.existsSync(configPath)) return null;
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as {
      projectId?: string;
    };
    if (
      typeof raw.projectId === 'string' &&
      raw.projectId.trim() &&
      raw.projectId !== 'remixed-project-id'
    ) {
      return raw.projectId.trim();
    }
    return null;
  } catch {
    return null;
  }
}

const FIREBASE_PROJECT_ID = loadFirebaseProjectId();

function getFirebaseAdminAuth() {
  if (!FIREBASE_PROJECT_ID) {
    return null;
  }
  const app = getApps().length
    ? getApp()
    : initializeAdminApp({ projectId: FIREBASE_PROJECT_ID });
  return getAdminAuth(app);
}

// Runtime configuration is centralized and persisted in quotaManager (server/ai/quotaManager.ts)

interface RateBucket {
  timestamps: number[];
}

/**
 * Isolated sliding-window rate limiter with accurate Retry-After header support.
 * Separate instances are used for chat vs. file uploads so uploading attachments never blocks chat requests.
 */
function createDynamicRateLimiter(
  scopeName: string,
  getMaxRequests: () => number,
  windowMs: number,
  getKey: (req: AuthenticatedRequest) => string
) {
  const buckets = new Map<string, RateBucket>();

  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const key = `${scopeName}:${getKey(req)}`;
    const now = Date.now();
    const cutoff = now - windowMs;
    const maxRequests = Math.max(2, getMaxRequests());

    const bucket = buckets.get(key) ?? { timestamps: [] };
    bucket.timestamps = bucket.timestamps.filter((t) => t > cutoff);

    if (bucket.timestamps.length >= maxRequests) {
      incrementEndpointCounter('rate_limit');
      const oldestInWindow = bucket.timestamps[0] || now;
      const retryAfterSec = Math.max(1, Math.ceil((oldestInWindow + windowMs - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error: {
          code: 'RATE_LIMIT',
          retryable: true,
          retryAfterSec,
          message: `Rate limit reached (${maxRequests} requests/minute). Please wait ${retryAfterSec}s and click Retry.`,
        },
      });
      return;
    }

    bucket.timestamps.push(now);
    buckets.set(key, bucket);

    if (buckets.size > 5000) {
      for (const [k, v] of buckets.entries()) {
        if (v.timestamps.every((t) => t <= cutoff)) {
          buckets.delete(k);
        }
      }
    }

    next();
  };
}

interface AuthenticatedRequest extends Request {
  authUser?: DecodedIdToken;
  authIdToken?: string;
}

function isUserAdmin(decoded?: DecodedIdToken): boolean {
  return evaluateExclusiveAdmin(decoded).isAdmin;
}

async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({
      error: {
        code: 'UNAUTHORIZED',
        retryable: false,
        message: 'Authentication is required. Please sign in to continue.',
      },
    });
    return;
  }

  const idToken = authHeader.slice(7).trim();
  if (!idToken) {
    res.status(401).json({
      error: {
        code: 'UNAUTHORIZED',
        retryable: false,
        message: 'Missing authentication token. Please sign in again.',
      },
    });
    return;
  }

  const adminAuth = getFirebaseAdminAuth();
  if (!adminAuth) {
    res.status(503).json({
      error: {
        code: 'INVALID_CONFIG',
        retryable: false,
        message: 'Firebase Authentication is not configured on the server.',
      },
    });
    return;
  }

  try {
    const decoded = await adminAuth.verifyIdToken(idToken);
    req.authUser = decoded;
    req.authIdToken = idToken;
    next();
  } catch {
    res.status(401).json({
      error: {
        code: 'UNAUTHORIZED',
        retryable: false,
        message: 'Your session has expired or is invalid. Please sign in again.',
      },
    });
  }
}

function requireAdmin(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  const decision = evaluateExclusiveAdmin(req.authUser);
  if (!decision.isAdmin) {
    recordAdminAuditEvent({
      action: 'UNAUTHORIZED_ADMIN_ATTEMPT',
      outcome: 'denied',
      endpoint: req.originalUrl || req.path,
      method: req.method,
      uid: req.authUser?.uid,
      email: req.authUser?.email,
      signInProvider: decision.signInProvider,
      reason: decision.reason,
    });
    res.status(403).json({
      error: {
        code: 'FORBIDDEN',
        retryable: false,
        message:
          'Access Denied. Administrator privileges are restricted exclusively to the verified owner account.',
      },
    });
    return;
  }
  next();
}

function validateChatMessages(raw: unknown): ChatMessagePayload[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new AIProviderError('VALIDATION', 'A non-empty list of messages is required.', 400, {
      retryable: false,
      errorSource: 'backend',
    });
  }

  // If the client sends more than MAX_MESSAGES_PER_REQUEST in a very long chat,
  // keep the first 2 messages (initial topic/attachments) + most recent messages instead of failing!
  const boundedRaw =
    raw.length > MAX_MESSAGES_PER_REQUEST
      ? [...raw.slice(0, 2), ...raw.slice(-(MAX_MESSAGES_PER_REQUEST - 2))]
      : raw;

  const sanitized: ChatMessagePayload[] = [];
  for (const item of boundedRaw) {
    if (!item || typeof item !== 'object') {
      throw new AIProviderError('VALIDATION', 'Invalid message structure.', 400, {
        retryable: false,
        errorSource: 'backend',
      });
    }
    const { role, content, attachmentIds } = item as {
      role?: unknown;
      content?: unknown;
      attachmentIds?: unknown;
    };
    if (role !== 'user' && role !== 'assistant') {
      throw new AIProviderError('VALIDATION', 'Invalid message role.', 400, {
        retryable: false,
        errorSource: 'backend',
      });
    }
    if (typeof content !== 'string') {
      throw new AIProviderError('VALIDATION', 'Message content must be text.', 400, {
        retryable: false,
        errorSource: 'backend',
      });
    }
    const trimmed = content.trim();
    const validAttachmentIds = Array.isArray(attachmentIds)
      ? attachmentIds
          .filter(
            (id): id is string => typeof id === 'string' && SAFE_ID_REGEX.test(id.trim())
          )
          .map((id) => id.trim())
          .slice(0, MAX_ATTACHMENTS_PER_MESSAGE)
      : undefined;

    if (!trimmed && (!validAttachmentIds || validAttachmentIds.length === 0)) {
      continue;
    }

    // Safely clamp extremely long individual historical messages rather than failing the conversation
    const safeContent =
      trimmed.length > MAX_MESSAGE_LENGTH
        ? `${trimmed.slice(0, MAX_MESSAGE_LENGTH)}\n...[truncated]`
        : trimmed;

    sanitized.push({
      role,
      content: safeContent,
      attachmentIds:
        validAttachmentIds && validAttachmentIds.length > 0
          ? validAttachmentIds
          : undefined,
    });
  }

  if (sanitized.length === 0) {
    throw new AIProviderError(
      'VALIDATION',
      'Please enter a message or attach a file before sending.',
      400,
      { retryable: false, errorSource: 'backend' }
    );
  }

  return sanitized;
}

function buildFallbackTitle(message: string): string {
  const cleaned = message.replace(/\s+/g, ' ').trim();
  if (!cleaned) return 'Multimodal Analysis';
  if (cleaned.length <= 48) {
    return cleaned;
  }
  const truncated = cleaned.slice(0, 48);
  const lastSpace = truncated.lastIndexOf(' ');
  return `${lastSpace > 20 ? truncated.slice(0, lastSpace) : truncated}...`;
}

export async function createNexGPTApp() {
  const app = express();
  app.set('trust proxy', 1);

  // Periodic cleanup of expired ephemeral uploads (every 10 minutes)
  setInterval(() => {
    sweepExpiredAttachments();
  }, 10 * 60 * 1000).unref();

  // Verify live Gemini API project model capabilities in the background on startup
  const startupProvider = getActiveAIProvider();
  if (startupProvider.isConfigured()) {
    void startupProvider.probeProjectQuota?.();
  }

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });

  // Support fast direct binary uploads (application/octet-stream) up to 65 MB
  // as well as resumable chunked uploads and JSON payloads up to 65 MB
  app.use(
    '/api/attachments/upload',
    express.raw({ type: 'application/octet-stream', limit: '65mb' })
  );
  app.use(
    '/api/attachments/upload-chunk',
    express.raw({ type: 'application/octet-stream', limit: '16mb' })
  );
  app.use(express.json({ limit: '65mb' }));

  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (
      err instanceof SyntaxError &&
      'status' in err &&
      (err as { status?: number }).status === 400
    ) {
      res.status(400).json({
        error: {
          code: 'VALIDATION',
          retryable: false,
          message: 'Malformed request payload.',
        },
      });
      return;
    }
    if (
      err &&
      typeof err === 'object' &&
      'type' in err &&
      (err as { type?: string }).type === 'entity.too.large'
    ) {
      const maxMb = Math.round(MAX_DOCUMENT_BYTES / (1024 * 1024));
      res.status(413).json({
        error: {
          code: 'PAYLOAD_TOO_LARGE',
          retryable: false,
          message: `Document exceeds the ${maxMb} MB supported limit. Please split the PDF into smaller sections or compress embedded images.`,
        },
      });
      return;
    }
    next(err);
  });

  // Dedicated IP/auxiliary rate limiters so uploads/titles never starve chat;
  // Chat per-user RPM, RPD, TPM, TPD, concurrency & fair-use queuing are managed intelligently by quotaManager.
  const chatIpRateLimiter = createDynamicRateLimiter(
    'chat-ip',
    () => quotaManager.getConfig().requestsPerMinutePerIp,
    60_000,
    (req) => req.ip || req.socket.remoteAddress || 'unknown'
  );

  const uploadIpRateLimiter = createDynamicRateLimiter(
    'upload-ip',
    () => Math.max(60, quotaManager.getConfig().requestsPerMinutePerIp),
    60_000,
    (req) => req.ip || req.socket.remoteAddress || 'unknown'
  );

  const uploadUserRateLimiter = createDynamicRateLimiter(
    'upload-user',
    () => Math.max(45, quotaManager.getConfig().requestsPerMinutePerUser),
    60_000,
    (req) => req.authUser?.uid || req.ip || 'anonymous'
  );

  const auxRateLimiter = createDynamicRateLimiter(
    'aux-user',
    () => Math.max(60, quotaManager.getConfig().requestsPerMinutePerUser),
    60_000,
    (req) => req.authUser?.uid || req.ip || 'anonymous'
  );

  // Public health check
  app.get('/api/health', (_req, res) => {
    const provider = getActiveAIProvider();
    const cfg = quotaManager.getConfig();
    res.json({
      status: cfg.aiGenerationEnabled ? 'ok' : 'maintenance',
      version: APP_VERSION,
      provider: provider.id,
      model: NEXGPT_AI_MODEL,
      configured: provider.isConfigured(),
      firebaseConfigured: Boolean(FIREBASE_PROJECT_ID),
      aiGenerationEnabled: cfg.aiGenerationEnabled,
      capabilities: {
        voiceTranscription: provider.id === 'gemini' && provider.isConfigured(),
        imageUnderstanding: provider.id === 'gemini' && provider.isConfigured(),
        videoUnderstanding: provider.id === 'gemini' && provider.isConfigured(),
        documentExtraction: true,
        mapsAndNavigation: isGoogleMapsConfigured(),
        universalLinkUnderstanding: true,
        personalMemory: Boolean(FIREBASE_PROJECT_ID),
      },
    });
  });

  // Authenticated session verification & server-authoritative role check
  app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const user = req.authUser!;
    const decision = evaluateExclusiveAdmin(user);
    res.json({
      uid: user.uid,
      email: user.email || '',
      emailVerified: Boolean(user.email_verified),
      phoneNumber: user.phone_number || '',
      signInProvider: decision.signInProvider,
      role: decision.role,
      isAdmin: decision.isAdmin,
    });
  });

  // Defense-in-depth router-level gate: EVERY /api/admin/* endpoint unconditionally requires
  // a verified Firebase Auth token AND exclusive verified Google admin identity.
  app.use('/api/admin', requireAuth, requireAdmin);

  // Exclusive administrator verification endpoint
  app.get(
    '/api/admin/verify',
    requireAuth,
    requireAdmin,
    (req: AuthenticatedRequest, res: Response) => {
      const user = req.authUser!;
      recordAdminAuditEvent({
        action: 'ADMIN_SESSION_VERIFIED',
        outcome: 'allowed',
        endpoint: '/api/admin/verify',
        method: 'GET',
        uid: user.uid,
        email: user.email,
        signInProvider: 'google.com',
      });
      res.json({
        authorized: true,
        role: 'ADMIN',
        email: user.email || '',
        verifiedAt: Date.now(),
      });
    }
  );

  // Administrator security audit logs endpoint
  app.get(
    '/api/admin/audit-logs',
    requireAuth,
    requireAdmin,
    (_req: AuthenticatedRequest, res: Response) => {
      res.json({
        logs: getAdminAuditLogs(100),
      });
    }
  );

  // Administrator metrics, live quotas, alerts & diagnostics endpoint (strictly admin-only)
  app.get(
    '/api/admin/metrics',
    requireAuth,
    requireAdmin,
    (req: AuthenticatedRequest, res: Response) => {
      const provider = getActiveAIProvider();
      const snapshot = getDiagnosticsSnapshot();
      const quota = quotaManager.getLiveSnapshot();
      const user = req.authUser!;
      recordAdminAuditEvent({
        action: 'ADMIN_METRICS_VIEWED',
        outcome: 'allowed',
        endpoint: '/api/admin/metrics',
        method: 'GET',
        uid: user.uid,
        email: user.email,
        signInProvider: 'google.com',
      });
      res.json({
        version: APP_VERSION,
        uptimeSeconds: Math.floor((Date.now() - SERVER_STARTED_AT) / 1000),
        provider: {
          id: provider.id,
          displayName: provider.displayName,
          model: NEXGPT_AI_MODEL,
          configured: provider.isConfigured(),
        },
        firebase: {
          projectId: FIREBASE_PROJECT_ID,
          configured: Boolean(FIREBASE_PROJECT_ID),
        },
        config: quotaManager.getConfig(),
        quota,
        usage: snapshot,
        auditLogs: getAdminAuditLogs(50),
      });
    }
  );

  // Administrator runtime quota & fair-use configuration update endpoint
  app.post(
    '/api/admin/config',
    requireAuth,
    requireAdmin,
    (req: AuthenticatedRequest, res: Response) => {
      const user = req.authUser!;
      const body = req.body as (Partial<AdminQuotaConfig> & { resetToDefaults?: boolean }) | undefined;
      const previousEnabled = quotaManager.getConfig().aiGenerationEnabled;
      const updated =
        body?.resetToDefaults === true
          ? quotaManager.resetToGenerousDefaults()
          : quotaManager.updateConfig(body || {});

      const action =
        body?.resetToDefaults === true
          ? 'ADMIN_CONFIG_RESET'
          : typeof body?.aiGenerationEnabled === 'boolean' &&
            body.aiGenerationEnabled !== previousEnabled &&
            Object.keys(body || {}).length === 1
          ? 'ADMIN_AI_GENERATION_TOGGLED'
          : 'ADMIN_CONFIG_UPDATED';

      const changedKeys = body ? Object.keys(body).slice(0, 12).join(', ') : 'none';
      recordAdminAuditEvent({
        action,
        outcome: 'allowed',
        endpoint: '/api/admin/config',
        method: 'POST',
        uid: user.uid,
        email: user.email,
        signInProvider: 'google.com',
        details:
          action === 'ADMIN_AI_GENERATION_TOGGLED'
            ? `aiGenerationEnabled=${updated.aiGenerationEnabled}`
            : `keys=[${changedKeys}]`,
      });

      res.json({
        config: updated,
        quota: quotaManager.getLiveSnapshot(),
      });
    }
  );

  // Administrator live Gemini project quota verification endpoint
  app.post(
    '/api/admin/quota-probe',
    requireAuth,
    requireAdmin,
    async (req: AuthenticatedRequest, res: Response) => {
      const user = req.authUser!;
      const provider = getActiveAIProvider();
      await provider.probeProjectQuota?.();
      recordAdminAuditEvent({
        action: 'ADMIN_QUOTA_PROBED',
        outcome: 'allowed',
        endpoint: '/api/admin/quota-probe',
        method: 'POST',
        uid: user.uid,
        email: user.email,
        signInProvider: 'google.com',
        details: `model=${NEXGPT_AI_MODEL}`,
      });
      res.json({
        quota: quotaManager.getLiveSnapshot(),
        config: quotaManager.getConfig(),
      });
    }
  );

  // Administrator alert acknowledgement / cleanup endpoint
  app.post(
    '/api/admin/alerts/ack',
    requireAuth,
    requireAdmin,
    (req: AuthenticatedRequest, res: Response) => {
      const user = req.authUser!;
      const body = req.body as { alertId?: unknown; clearAcknowledged?: unknown } | undefined;
      if (body?.clearAcknowledged === true) {
        quotaManager.clearAcknowledgedAlerts();
        recordAdminAuditEvent({
          action: 'ADMIN_ALERTS_CLEARED',
          outcome: 'allowed',
          endpoint: '/api/admin/alerts/ack',
          method: 'POST',
          uid: user.uid,
          email: user.email,
          signInProvider: 'google.com',
        });
      } else if (typeof body?.alertId === 'string' && body.alertId.trim()) {
        quotaManager.acknowledgeAlert(body.alertId.trim());
        recordAdminAuditEvent({
          action: 'ADMIN_ALERT_ACKNOWLEDGED',
          outcome: 'allowed',
          endpoint: '/api/admin/alerts/ack',
          method: 'POST',
          uid: user.uid,
          email: user.email,
          signInProvider: 'google.com',
          details: `alertId=${body.alertId.trim().slice(0, 64)}`,
        });
      }
      res.json({
        quota: quotaManager.getLiveSnapshot(),
      });
    }
  );

  // Administrator daily & monthly usage report export endpoint
  app.get(
    '/api/admin/reports',
    requireAuth,
    requireAdmin,
    (req: AuthenticatedRequest, res: Response) => {
      const user = req.authUser!;
      const quota = quotaManager.getLiveSnapshot();
      recordAdminAuditEvent({
        action: 'ADMIN_REPORTS_EXPORTED',
        outcome: 'allowed',
        endpoint: '/api/admin/reports',
        method: 'GET',
        uid: user.uid,
        email: user.email,
        signInProvider: 'google.com',
      });
      res.json({
        generatedAt: new Date().toISOString(),
        model: NEXGPT_AI_MODEL,
        dailyReports: quota.dailyReports,
        monthlyReports: quota.monthlyReports,
      });
    }
  );

  // Authenticated Speech-to-Text Audio Transcription Endpoint (centralized on gemini-3.5-flash-lite)
  app.post(
    '/api/transcribe',
    requireAuth,
    auxRateLimiter,
    async (req: AuthenticatedRequest, res: Response) => {
      const requestId = createRequestId('stt');
      const startedAt = Date.now();
      incrementEndpointCounter('transcribe');

      if (!quotaManager.getConfig().aiGenerationEnabled) {
        res.status(503).json({
          error: {
            code: 'UNAVAILABLE',
            retryable: true,
            message: SERVICE_PAUSED_MESSAGE,
          },
        });
        return;
      }

      const body = req.body as {
        audioBase64?: unknown;
        mimeType?: unknown;
        language?: unknown;
      };

      if (typeof body?.audioBase64 !== 'string' || !body.audioBase64.trim()) {
        res.status(400).json({
          error: {
            code: 'VALIDATION',
            retryable: false,
            message: 'Audio recording data is required for transcription.',
          },
        });
        return;
      }

      const rawBase64 = body.audioBase64.includes(',')
        ? body.audioBase64.split(',')[1]
        : body.audioBase64;

      const approxBytes = Math.ceil((rawBase64.length * 3) / 4);
      if (approxBytes > MAX_AUDIO_BYTES) {
        res.status(413).json({
          error: {
            code: 'PAYLOAD_TOO_LARGE',
            retryable: false,
            message: 'Audio recording exceeds the 10 MB limit. Please record a shorter clip.',
          },
        });
        return;
      }

      const provider = getActiveAIProvider();
      if (!provider.isConfigured()) {
        res.status(503).json({
          error: {
            code: 'INVALID_CONFIG',
            retryable: false,
            message: 'AI transcription service is not configured.',
          },
        });
        return;
      }

      let transcribeLease: Awaited<ReturnType<typeof quotaManager.acquireLease>> | null = null;
      try {
        transcribeLease = await quotaManager.acquireLease({
          userId: req.authUser!.uid,
          endpoint: 'transcribe',
          estimatedTokens: Math.max(250, Math.ceil(approxBytes / 1000)),
        });

        const result = await provider.transcribeAudio({
          audioBase64: rawBase64,
          mimeType: typeof body.mimeType === 'string' ? body.mimeType : 'audio/webm',
        });

        transcribeLease.complete({
          inputTokens: result.inputTokens,
          outputTokens: result.outputTokens,
          succeeded: true,
        });

        recordStructuredRequestLog({
          requestId,
          conversationId: 'voice',
          safeUserId: toSafeUserId(req.authUser?.uid),
          endpoint: '/api/transcribe',
          model: result.model,
          startedAt,
          completedAt: Date.now(),
          durationMs: Date.now() - startedAt,
          status: 'success',
          httpStatus: 200,
          errorCategory: null,
          errorSource: null,
          estimatedInputTokens: result.inputTokens,
          estimatedOutputTokens: result.outputTokens,
          retryCount: 0,
        });

        res.json({
          text: result.text,
          detectedLanguage: result.detectedLanguage || null,
        });
      } catch (err) {
        transcribeLease?.complete({
          inputTokens: 0,
          outputTokens: 0,
          succeeded: false,
        });
        const apiErr =
          err instanceof AIProviderError
            ? err
            : new AIProviderError(
                'UNAVAILABLE',
                'Could not transcribe audio. Please try speaking again.',
                502,
                { retryable: true, errorSource: 'gemini' }
              );
        if (apiErr.retryAfterSec) {
          res.setHeader('Retry-After', String(apiErr.retryAfterSec));
        }
        recordBackendError({
          requestId,
          endpoint: '/api/transcribe',
          code: apiErr.code,
          source: apiErr.errorSource,
          httpStatus: apiErr.statusCode,
          summary: apiErr.message,
        });
        res.status(apiErr.statusCode).json({
          error: {
            code: apiErr.code,
            retryable: apiErr.retryable,
            retryAfterSec: apiErr.retryAfterSec,
            message: apiErr.message,
          },
        });
      }
    }
  );

  // Authenticated Text-to-Speech (TTS) Endpoint via Google Gemini TTS ("gemini-3.8-flash-tts" / Kore preset)
  const ALLOWED_TTS_VOICES = new Set(['Kore', 'Puck', 'Charon', 'Fenrir', 'Zephyr']);
  const SERVER_TTS_CACHE_MAX = 40;
  const serverTtsAudioCache = new Map<
    string,
    {
      audioBase64: string;
      mimeType: string;
      voiceName: 'Kore' | 'Puck' | 'Charon' | 'Fenrir' | 'Zephyr';
      model: string;
    }
  >();
  const serverTtsInFlight = new Map<
    string,
    Promise<{
      audioBase64: string;
      mimeType: string;
      voiceName: 'Kore' | 'Puck' | 'Charon' | 'Fenrir' | 'Zephyr';
      model: string;
      inputTokens: number;
      outputTokens: number;
    }>
  >();

  app.post(
    '/api/tts',
    requireAuth,
    auxRateLimiter,
    async (req: AuthenticatedRequest, res: Response) => {
      const requestId = createRequestId('tts');
      const startedAt = Date.now();

      if (!quotaManager.getConfig().aiGenerationEnabled) {
        res.status(503).json({
          error: {
            code: 'UNAVAILABLE',
            retryable: true,
            message: SERVICE_PAUSED_MESSAGE,
          },
        });
        return;
      }

      const body = req.body as {
        text?: unknown;
        voiceName?: unknown;
        stylePrompt?: unknown;
        language?: unknown;
      };

      if (typeof body?.text !== 'string' || !body.text.trim()) {
        res.status(400).json({
          error: {
            code: 'VALIDATION',
            retryable: false,
            message: 'Text content is required for speech generation.',
          },
        });
        return;
      }

      const trimmedText = body.text.trim().slice(0, 4000);
      const voiceName = (
        typeof body.voiceName === 'string' && ALLOWED_TTS_VOICES.has(body.voiceName)
          ? body.voiceName
          : 'Kore'
      ) as 'Kore' | 'Puck' | 'Charon' | 'Fenrir' | 'Zephyr';

      const stylePrompt =
        typeof body.stylePrompt === 'string' && body.stylePrompt.trim()
          ? body.stylePrompt.trim().slice(0, 450)
          : undefined;
      const language =
        typeof body.language === 'string' && body.language.trim()
          ? body.language.trim().slice(0, 16)
          : undefined;

      const cacheKey = `${voiceName}:${language || 'auto'}:${stylePrompt || 'default'}:${trimmedText}`;
      const cachedAudio = serverTtsAudioCache.get(cacheKey);
      if (cachedAudio) {
        res.json({
          audioBase64: cachedAudio.audioBase64,
          mimeType: cachedAudio.mimeType,
          voiceName: cachedAudio.voiceName,
          model: cachedAudio.model,
          cached: true,
        });
        return;
      }

      const provider = getActiveAIProvider();
      if (!provider.isConfigured() || !provider.synthesizeSpeech) {
        res.status(503).json({
          error: {
            code: 'INVALID_CONFIG',
            retryable: false,
            message: 'Google Gemini TTS service is not configured on the server.',
          },
        });
        return;
      }

      try {
        let pendingPromise = serverTtsInFlight.get(cacheKey);
        if (!pendingPromise) {
          pendingPromise = provider
            .synthesizeSpeech({
              text: trimmedText,
              voiceName,
              stylePrompt,
              language,
            })
            .finally(() => {
              serverTtsInFlight.delete(cacheKey);
            });
          serverTtsInFlight.set(cacheKey, pendingPromise);
        }

        const result = await pendingPromise;

        if (serverTtsAudioCache.size >= SERVER_TTS_CACHE_MAX) {
          const oldestKey = serverTtsAudioCache.keys().next().value;
          if (oldestKey) {
            serverTtsAudioCache.delete(oldestKey);
          }
        }
        serverTtsAudioCache.set(cacheKey, {
          audioBase64: result.audioBase64,
          mimeType: result.mimeType,
          voiceName: result.voiceName,
          model: result.model,
        });

        recordStructuredRequestLog({
          requestId,
          conversationId: 'tts',
          safeUserId: toSafeUserId(req.authUser?.uid),
          endpoint: '/api/tts',
          model: result.model,
          startedAt,
          completedAt: Date.now(),
          durationMs: Date.now() - startedAt,
          status: 'success',
          httpStatus: 200,
          errorCategory: null,
          errorSource: null,
          estimatedInputTokens: result.inputTokens,
          estimatedOutputTokens: result.outputTokens,
          retryCount: 0,
        });

        res.json({
          audioBase64: result.audioBase64,
          mimeType: result.mimeType,
          voiceName: result.voiceName,
          model: result.model,
        });
      } catch (err) {
        const apiErr =
          err instanceof AIProviderError
            ? err
            : new AIProviderError(
                'UNAVAILABLE',
                'Could not generate speech audio right now.',
                502,
                { retryable: true, errorSource: 'gemini' }
              );
        if (apiErr.retryAfterSec) {
          res.setHeader('Retry-After', String(apiErr.retryAfterSec));
        }
        recordBackendError({
          requestId,
          endpoint: '/api/tts',
          code: apiErr.code,
          source: apiErr.errorSource,
          httpStatus: apiErr.statusCode,
          summary: apiErr.message,
        });
        res.status(apiErr.statusCode).json({
          error: {
            code: apiErr.code,
            retryable: apiErr.retryable,
            retryAfterSec: apiErr.retryAfterSec,
            message: apiErr.message,
          },
        });
      }
    }
  );

  // Authenticated Multimodal Attachment Upload & Validation Endpoint
  // Supports both raw binary (application/octet-stream) and JSON base64 payloads
  app.post(
    '/api/attachments/upload',
    uploadIpRateLimiter,
    requireAuth,
    uploadUserRateLimiter,
    async (req: AuthenticatedRequest, res: Response) => {
      const requestId = createRequestId('att');
      const startedAt = Date.now();
      incrementEndpointCounter('upload');
      const user = req.authUser!;

      try {
        let record;

        if (Buffer.isBuffer(req.body)) {
          // Fast direct binary upload path
          const rawFileNameHeader = req.headers['x-file-name'];
          const decodedFileName =
            typeof rawFileNameHeader === 'string' && rawFileNameHeader.trim()
              ? decodeURIComponent(rawFileNameHeader.trim())
              : 'attachment';
          const mimeTypeHeader =
            typeof req.headers['x-mime-type'] === 'string'
              ? req.headers['x-mime-type'].trim()
              : '';
          const convIdHeader =
            typeof req.headers['x-conversation-id'] === 'string'
              ? req.headers['x-conversation-id'].trim()
              : undefined;
          const videoDurationHeader =
            typeof req.headers['x-video-duration'] === 'string'
              ? parseFloat(req.headers['x-video-duration'])
              : undefined;

          record = await processAndStoreAttachment({
            userId: user.uid,
            conversationId: convIdHeader,
            fileName: decodedFileName,
            mimeType: mimeTypeHeader,
            fileSize: req.body.length,
            buffer: req.body,
            videoDurationSec:
              typeof videoDurationHeader === 'number' && Number.isFinite(videoDurationHeader)
                ? videoDurationHeader
                : undefined,
          });
        } else {
          // JSON payload path (also used when extractedFrames are included for large videos)
          const body = req.body as {
            conversationId?: unknown;
            fileName?: unknown;
            mimeType?: unknown;
            fileSize?: unknown;
            base64Data?: unknown;
            videoDurationSec?: unknown;
            extractedFrames?: unknown;
          };

          if (typeof body?.fileName !== 'string' || !body.fileName.trim()) {
            res.status(400).json({
              error: {
                code: 'VALIDATION',
                retryable: false,
                message: 'File name is required.',
              },
            });
            return;
          }
          if (typeof body?.base64Data !== 'string' || !body.base64Data.trim()) {
            res.status(400).json({
              error: {
                code: 'VALIDATION',
                retryable: false,
                message: 'File content is required.',
              },
            });
            return;
          }

          record = await processAndStoreAttachment({
            userId: user.uid,
            conversationId:
              typeof body.conversationId === 'string' ? body.conversationId : undefined,
            fileName: body.fileName,
            mimeType: typeof body.mimeType === 'string' ? body.mimeType : '',
            fileSize: typeof body.fileSize === 'number' ? body.fileSize : 0,
            base64Data: body.base64Data,
            videoDurationSec:
              typeof body.videoDurationSec === 'number' ? body.videoDurationSec : undefined,
            extractedFrames: Array.isArray(body.extractedFrames)
              ? (body.extractedFrames as Array<{
                  timestampSec?: number;
                  mimeType?: string;
                  base64Data?: string;
                }>)
              : undefined,
          });
        }

        recordAttachmentOutcome(true);
        recordStructuredRequestLog({
          requestId,
          conversationId: record.conversationId,
          safeUserId: toSafeUserId(user.uid),
          endpoint: '/api/attachments/upload',
          model: record.category,
          startedAt,
          completedAt: Date.now(),
          durationMs: Date.now() - startedAt,
          status: 'success',
          httpStatus: 200,
          errorCategory: null,
          errorSource: null,
          estimatedInputTokens: estimateTextTokens(record.extractedText || ''),
          estimatedOutputTokens: 0,
          retryCount: 0,
        });

        res.json({
          attachment: {
            attachmentId: record.attachmentId,
            fileName: record.fileName,
            fileType: record.fileType,
            category: record.category,
            fileSize: record.fileSize,
            storageRef: record.storageRef,
            processingStatus: record.processingStatus,
            summaryPreview: record.summaryPreview,
            pageCount: record.pageCount,
            sheetCount: record.sheetCount,
            isScannedOrVisualPdf: record.isScannedOrVisualPdf,
            createdAt: record.createdAt,
          },
        });
      } catch (err) {
        recordAttachmentOutcome(false);
        const apiErr =
          err instanceof AIProviderError
            ? err
            : new AIProviderError(
                'VALIDATION',
                'Your file was uploaded, but document extraction failed.',
                400,
                { retryable: false, errorSource: 'attachment' }
              );

        recordBackendError({
          requestId,
          endpoint: '/api/attachments/upload',
          code: apiErr.code,
          source: 'attachment',
          httpStatus: apiErr.statusCode,
          summary: apiErr.message,
        });

        recordStructuredRequestLog({
          requestId,
          conversationId: 'upload',
          safeUserId: toSafeUserId(user.uid),
          endpoint: '/api/attachments/upload',
          model: 'attachment-processor',
          startedAt,
          completedAt: Date.now(),
          durationMs: Date.now() - startedAt,
          status: 'error',
          httpStatus: apiErr.statusCode,
          errorCategory: apiErr.code,
          errorSource: 'attachment',
          estimatedInputTokens: 0,
          estimatedOutputTokens: 0,
          retryCount: 0,
        });

        res.status(apiErr.statusCode).json({
          error: {
            code: apiErr.code,
            retryable: apiErr.retryable,
            message: apiErr.message,
          },
        });
      }
    }
  );

  // Authenticated Resumable Chunked Upload Endpoint for Large PDFs & Media
  app.post(
    '/api/attachments/upload-chunk',
    uploadIpRateLimiter,
    requireAuth,
    uploadUserRateLimiter,
    async (req: AuthenticatedRequest, res: Response) => {
      const requestId = createRequestId('chk');
      const startedAt = Date.now();
      const user = req.authUser!;

      try {
        if (!Buffer.isBuffer(req.body)) {
          throw new AIProviderError('VALIDATION', 'Binary chunk payload is required.', 400, {
            retryable: false,
            errorSource: 'attachment',
          });
        }

        const uploadId =
          typeof req.headers['x-upload-id'] === 'string'
            ? req.headers['x-upload-id'].trim()
            : '';
        const chunkIndex = parseInt(String(req.headers['x-chunk-index'] ?? '-1'), 10);
        const totalChunks = parseInt(String(req.headers['x-total-chunks'] ?? '0'), 10);
        const rawFileNameHeader = req.headers['x-file-name'];
        const decodedFileName =
          typeof rawFileNameHeader === 'string' && rawFileNameHeader.trim()
            ? decodeURIComponent(rawFileNameHeader.trim())
            : 'attachment.pdf';
        const mimeTypeHeader =
          typeof req.headers['x-mime-type'] === 'string'
            ? req.headers['x-mime-type'].trim()
            : 'application/pdf';
        const convIdHeader =
          typeof req.headers['x-conversation-id'] === 'string'
            ? req.headers['x-conversation-id'].trim()
            : undefined;
        const videoDurationHeader =
          typeof req.headers['x-video-duration'] === 'string'
            ? parseFloat(req.headers['x-video-duration'])
            : undefined;

        const outcome = await appendAttachmentChunkAndFinalize({
          userId: user.uid,
          uploadId,
          chunkIndex,
          totalChunks,
          chunkBuffer: req.body,
          fileName: decodedFileName,
          mimeType: mimeTypeHeader,
          conversationId: convIdHeader,
          videoDurationSec:
            typeof videoDurationHeader === 'number' && Number.isFinite(videoDurationHeader)
              ? videoDurationHeader
              : undefined,
        });

        if (!outcome.completed || !outcome.record) {
          res.json({
            completed: false,
            receivedChunk: outcome.receivedChunk,
            totalChunks: outcome.totalChunks,
          });
          return;
        }

        const record = outcome.record;
        incrementEndpointCounter('upload');
        recordAttachmentOutcome(true);
        recordStructuredRequestLog({
          requestId,
          conversationId: record.conversationId,
          safeUserId: toSafeUserId(user.uid),
          endpoint: '/api/attachments/upload-chunk',
          model: record.category,
          startedAt,
          completedAt: Date.now(),
          durationMs: Date.now() - startedAt,
          status: 'success',
          httpStatus: 200,
          errorCategory: null,
          errorSource: null,
          estimatedInputTokens: estimateTextTokens(record.extractedText || ''),
          estimatedOutputTokens: 0,
          retryCount: 0,
        });

        res.json({
          completed: true,
          attachment: {
            attachmentId: record.attachmentId,
            fileName: record.fileName,
            fileType: record.fileType,
            category: record.category,
            fileSize: record.fileSize,
            storageRef: record.storageRef,
            processingStatus: record.processingStatus,
            summaryPreview: record.summaryPreview,
            pageCount: record.pageCount,
            sheetCount: record.sheetCount,
            isScannedOrVisualPdf: record.isScannedOrVisualPdf,
            createdAt: record.createdAt,
          },
        });
      } catch (err) {
        recordAttachmentOutcome(false);
        const apiErr =
          err instanceof AIProviderError
            ? err
            : new AIProviderError(
                'VALIDATION',
                'Your file chunk was uploaded, but document extraction failed.',
                400,
                { retryable: true, errorSource: 'attachment' }
              );
        recordBackendError({
          requestId,
          endpoint: '/api/attachments/upload-chunk',
          code: apiErr.code,
          source: 'attachment',
          httpStatus: apiErr.statusCode,
          summary: apiErr.message,
        });
        res.status(apiErr.statusCode).json({
          error: {
            code: apiErr.code,
            retryable: apiErr.retryable,
            message: apiErr.message,
          },
        });
      }
    }
  );

  // Authenticated Single Attachment Deletion Endpoint
  app.delete(
    '/api/attachments/:attachmentId',
    requireAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const user = req.authUser!;
      const attachmentId = String(req.params.attachmentId || '');
      const deleted = deleteStoredAttachment(user.uid, attachmentId);
      res.json({ deleted });
    }
  );

  // Authenticated Attachment Cleanup Endpoint (on conversation/account deletion)
  app.post(
    '/api/attachments/cleanup',
    requireAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const user = req.authUser!;
      const conversationId =
        typeof (req.body as { conversationId?: unknown })?.conversationId === 'string'
          ? (req.body as { conversationId: string }).conversationId
          : undefined;
      const removed = cleanupUserAttachments(user.uid, conversationId);
      res.json({ removed });
    }
  );

  // =========================================================================
  // Part L: Google Maps Platform Proxy API & Part M: Universal Link Processing
  // (Strictly Authenticated; never exposes secrets or persists raw user GPS)
  // =========================================================================

  const parseValidCoordinates = (raw: unknown): UserLocationPoint | undefined => {
    if (!raw || typeof raw !== 'object') return undefined;
    const obj = raw as { lat?: unknown; lng?: unknown; accuracy?: unknown };
    if (
      typeof obj.lat !== 'number' ||
      typeof obj.lng !== 'number' ||
      !Number.isFinite(obj.lat) ||
      !Number.isFinite(obj.lng) ||
      obj.lat < -90 ||
      obj.lat > 90 ||
      obj.lng < -180 ||
      obj.lng > 180
    ) {
      return undefined;
    }
    return {
      lat: obj.lat,
      lng: obj.lng,
      accuracy:
        typeof obj.accuracy === 'number' && Number.isFinite(obj.accuracy) && obj.accuracy >= 0
          ? obj.accuracy
          : undefined,
    };
  };

  const handleMapsRouteError = (err: unknown, res: Response) => {
    if (err instanceof MapsApiError) {
      res.status(err.statusCode).json({
        error: {
          code: err.code,
          retryable: err.code === 'GMP_TIMEOUT' || err.code === 'GMP_UPSTREAM',
          message: err.message,
        },
      });
      return;
    }
    res.status(502).json({
      error: {
        code: 'GMP_UPSTREAM',
        retryable: true,
        message: 'Google Maps service is temporarily unavailable.',
      },
    });
  };

  app.get('/api/maps/client-config', requireAuth, auxRateLimiter, (_req, res) => {
    res.json(getClientMapsConfig());
  });

  app.post(
    '/api/maps/geocode',
    requireAuth,
    auxRateLimiter,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const query = typeof (req.body as { query?: unknown })?.query === 'string'
          ? (req.body as { query: string }).query.trim()
          : '';
        if (!query || query.length > 300) {
          res.status(400).json({
            error: { code: 'GMP_VALIDATION', retryable: false, message: 'A valid place query is required.' },
          });
          return;
        }
        const result = await geocodePlace({ query });
        res.json({ result });
      } catch (err) {
        handleMapsRouteError(err, res);
      }
    }
  );

  app.post(
    '/api/maps/reverse-geocode',
    requireAuth,
    auxRateLimiter,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const coords = parseValidCoordinates(req.body);
        if (!coords) {
          res.status(400).json({
            error: { code: 'GMP_VALIDATION', retryable: false, message: 'Valid latitude and longitude are required.' },
          });
          return;
        }
        const result = await reverseGeocodeCoords({ lat: coords.lat, lng: coords.lng });
        res.json({ result });
      } catch (err) {
        handleMapsRouteError(err, res);
      }
    }
  );

  app.post(
    '/api/maps/places/search',
    requireAuth,
    auxRateLimiter,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const body = (req.body || {}) as {
          query?: unknown;
          userLocation?: unknown;
          radiusMeters?: unknown;
          openNow?: unknown;
          minRating?: unknown;
        };
        const query = typeof body.query === 'string' ? body.query.trim() : '';
        if (!query || query.length > 300) {
          res.status(400).json({
            error: { code: 'GMP_VALIDATION', retryable: false, message: 'A valid place search query is required.' },
          });
          return;
        }
        const userLocation = parseValidCoordinates(body.userLocation);
        const result = await searchPlaces({
          query,
          userLocation,
          radiusMeters: typeof body.radiusMeters === 'number' ? body.radiusMeters : undefined,
          openNow: body.openNow === true,
          minRating: typeof body.minRating === 'number' ? body.minRating : undefined,
        });
        res.json(result);
      } catch (err) {
        handleMapsRouteError(err, res);
      }
    }
  );

  app.post(
    '/api/maps/routes/compute',
    requireAuth,
    auxRateLimiter,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const body = (req.body || {}) as {
          origin?: unknown;
          destination?: unknown;
          waypoints?: unknown;
          travelMode?: unknown;
          alternatives?: unknown;
          optimizeWaypoints?: unknown;
          userLocation?: unknown;
        };
        const validOriginStop = parseValidCoordinates(body.origin);
        const validDestStop = parseValidCoordinates(body.destination);
        const originStr = typeof body.origin === 'string' ? body.origin.trim() : '';
        const destStr = typeof body.destination === 'string' ? body.destination.trim() : '';

        if ((!validOriginStop && !originStr) || (!validDestStop && !destStr)) {
          res.status(400).json({
            error: {
              code: 'GMP_VALIDATION',
              retryable: false,
              message: 'Valid origin and destination are required.',
            },
          });
          return;
        }

        const rawMode = body.travelMode;
        if (
          rawMode !== undefined &&
          rawMode !== 'DRIVE' &&
          rawMode !== 'WALK' &&
          rawMode !== 'BICYCLE'
        ) {
          res.status(400).json({
            error: {
              code: 'GMP_VALIDATION',
              retryable: false,
              message: 'Only DRIVE, WALK, and BICYCLE travel modes are supported.',
            },
          });
          return;
        }
        const travelMode: MapTravelMode = rawMode || 'DRIVE';

        const waypoints = Array.isArray(body.waypoints)
          ? body.waypoints
              .map((w) => {
                const coords = parseValidCoordinates(w);
                if (coords) {
                  const label =
                    typeof (w as { label?: unknown })?.label === 'string'
                      ? (w as { label: string }).label
                      : 'Stop';
                  return { ...coords, label, role: 'waypoint' as const };
                }
                return typeof w === 'string' ? w.trim() : '';
              })
              .filter(Boolean)
          : undefined;

        const mapData = await computeRoute({
          origin: validOriginStop
            ? {
                ...validOriginStop,
                label:
                  typeof (body.origin as { label?: unknown })?.label === 'string'
                    ? (body.origin as { label: string }).label
                    : 'Origin',
                role: 'origin',
              }
            : originStr,
          destination: validDestStop
            ? {
                ...validDestStop,
                label:
                  typeof (body.destination as { label?: unknown })?.label === 'string'
                    ? (body.destination as { label: string }).label
                    : 'Destination',
                role: 'destination',
              }
            : destStr,
          waypoints,
          travelMode,
          alternatives: body.alternatives !== false,
          optimizeWaypoints: body.optimizeWaypoints === true,
          userLocation: parseValidCoordinates(body.userLocation),
        });

        res.json({ mapData });
      } catch (err) {
        handleMapsRouteError(err, res);
      }
    }
  );

  app.post(
    '/api/links/process',
    requireAuth,
    auxRateLimiter,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const body = (req.body || {}) as { text?: unknown; conversationId?: unknown };
        const text = typeof body.text === 'string' ? body.text.trim() : '';
        if (!text || text.length > 8000) {
          res.status(400).json({
            error: { code: 'VALIDATION', retryable: false, message: 'A valid URL or prompt text is required.' },
          });
          return;
        }
        const conversationId =
          typeof body.conversationId === 'string' && SAFE_ID_REGEX.test(body.conversationId)
            ? body.conversationId
            : 'active';

        const result = await processConversationUrls({
          userId: req.authUser!.uid,
          conversationId,
          userMessage: text,
        });
        res.json({
          sources: result.sources,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to process link.';
        res.status(400).json({
          error: { code: 'VALIDATION', retryable: false, message: msg },
        });
      }
    }
  );

  // =========================================================================
  // Persistent Cross-Chat Personal Memory API (Strictly per-UID authenticated)
  // =========================================================================

  app.get(
    '/api/memories',
    requireAuth,
    auxRateLimiter,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const uid = req.authUser!.uid;
        const idToken = req.authIdToken!;
        const bypassCache = req.query.fresh === '1';
        const data = await listUserMemoriesFromFirestore(uid, idToken, { bypassCache });
        res.json({
          memories: data.memories,
          memoryEnabled: data.memoryEnabled,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Could not load personal memories.';
        res.status(500).json({
          error: { code: 'INTERNAL_ERROR', retryable: true, message: msg },
        });
      }
    }
  );

  app.post(
    '/api/memories',
    requireAuth,
    auxRateLimiter,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const uid = req.authUser!.uid;
        const idToken = req.authIdToken!;
        const body = req.body as {
          category?: unknown;
          memoryKey?: unknown;
          memoryContent?: unknown;
          importance?: unknown;
          sourceConversationId?: unknown;
        };

        if (typeof body?.memoryContent !== 'string' || body.memoryContent.trim().length < 2) {
          res.status(400).json({
            error: {
              code: 'VALIDATION',
              retryable: false,
              message: 'Please provide memory text to save.',
            },
          });
          return;
        }

        const category: MemoryCategory =
          typeof body.category === 'string' &&
          (VALID_MEMORY_CATEGORIES as readonly string[]).includes(body.category)
            ? (body.category as MemoryCategory)
            : 'Other';
        const memoryKey =
          typeof body.memoryKey === 'string' && body.memoryKey.trim()
            ? normalizeMemoryKey(body.memoryKey, category)
            : normalizeMemoryKey(`${category.toLowerCase()}.${body.memoryContent.slice(0, 32)}`, category);
        const importance =
          typeof body.importance === 'number' && Number.isFinite(body.importance)
            ? Math.min(5, Math.max(1, Math.round(body.importance)))
            : 4;
        const sourceConversationId =
          typeof body.sourceConversationId === 'string' &&
          SAFE_ID_REGEX.test(body.sourceConversationId)
            ? body.sourceConversationId
            : '';

        const result = await upsertUserMemoryInFirestore(uid, idToken, {
          category,
          memoryKey,
          memoryContent: body.memoryContent.trim(),
          importance,
          sourceConversationId,
        });

        res.status(result.action === 'created' ? 201 : 200).json(result);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Could not save memory.';
        const isPolicyOrValidation =
          /security|privacy|empty|short|sensitive|cannot|rejected|invalid/i.test(msg);
        res.status(isPolicyOrValidation ? 400 : 500).json({
          error: {
            code: isPolicyOrValidation ? 'VALIDATION' : 'INTERNAL_ERROR',
            retryable: !isPolicyOrValidation,
            message: msg,
          },
        });
      }
    }
  );

  app.patch(
    '/api/memories/:memoryId',
    requireAuth,
    auxRateLimiter,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const uid = req.authUser!.uid;
        const idToken = req.authIdToken!;
        const memoryId = String(req.params.memoryId || '').trim();
        if (!SAFE_ID_REGEX.test(memoryId)) {
          res.status(400).json({
            error: { code: 'VALIDATION', retryable: false, message: 'Invalid memory ID.' },
          });
          return;
        }

        const body = req.body as {
          category?: unknown;
          memoryKey?: unknown;
          memoryContent?: unknown;
          importance?: unknown;
          status?: unknown;
        };

        const patch: {
          category?: MemoryCategory;
          memoryKey?: string;
          memoryContent?: string;
          importance?: number;
          status?: MemoryStatus;
        } = {};

        if (
          typeof body?.category === 'string' &&
          (VALID_MEMORY_CATEGORIES as readonly string[]).includes(body.category)
        ) {
          patch.category = body.category as MemoryCategory;
        }
        if (typeof body?.memoryKey === 'string' && body.memoryKey.trim()) {
          patch.memoryKey = body.memoryKey.trim();
        }
        if (typeof body?.memoryContent === 'string') {
          patch.memoryContent = body.memoryContent.trim();
        }
        if (typeof body?.importance === 'number' && Number.isFinite(body.importance)) {
          patch.importance = Math.min(5, Math.max(1, Math.round(body.importance)));
        }
        if (body?.status === 'active' || body?.status === 'archived') {
          patch.status = body.status;
        }

        const updated = await updateUserMemoryInFirestore(uid, idToken, memoryId, patch);
        if (!updated) {
          res.status(404).json({
            error: { code: 'VALIDATION', retryable: false, message: 'Memory not found or no changes provided.' },
          });
          return;
        }

        res.json({ memory: updated });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Could not update memory.';
        const isPolicyOrValidation =
          /security|privacy|empty|short|sensitive|cannot|rejected|invalid/i.test(msg);
        res.status(isPolicyOrValidation ? 400 : 500).json({
          error: {
            code: isPolicyOrValidation ? 'VALIDATION' : 'INTERNAL_ERROR',
            retryable: !isPolicyOrValidation,
            message: msg,
          },
        });
      }
    }
  );

  app.delete(
    '/api/memories/:memoryId',
    requireAuth,
    auxRateLimiter,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const uid = req.authUser!.uid;
        const idToken = req.authIdToken!;
        const memoryId = String(req.params.memoryId || '').trim();
        if (!SAFE_ID_REGEX.test(memoryId)) {
          res.status(400).json({
            error: { code: 'VALIDATION', retryable: false, message: 'Invalid memory ID.' },
          });
          return;
        }
        const deleted = await deleteUserMemoryInFirestore(uid, idToken, memoryId);
        res.json({ deleted, memoryId });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Could not delete memory.';
        res.status(500).json({
          error: { code: 'INTERNAL_ERROR', retryable: true, message: msg },
        });
      }
    }
  );

  app.delete(
    '/api/memories',
    requireAuth,
    auxRateLimiter,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const uid = req.authUser!.uid;
        const idToken = req.authIdToken!;
        const deletedCount = await clearAllUserMemoriesInFirestore(uid, idToken);
        res.json({ cleared: true, deletedCount });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Could not clear personal memories.';
        res.status(500).json({
          error: { code: 'INTERNAL_ERROR', retryable: true, message: msg },
        });
      }
    }
  );

  app.post(
    '/api/memories/settings',
    requireAuth,
    auxRateLimiter,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const uid = req.authUser!.uid;
        const idToken = req.authIdToken!;
        const enabled = (req.body as { memoryEnabled?: unknown })?.memoryEnabled;
        if (typeof enabled !== 'boolean') {
          res.status(400).json({
            error: {
              code: 'VALIDATION',
              retryable: false,
              message: 'memoryEnabled must be a boolean.',
            },
          });
          return;
        }
        const saved = await setUserMemoryEnabledInFirestore(uid, idToken, enabled);
        res.json({ memoryEnabled: saved });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Could not update memory setting.';
        res.status(500).json({
          error: { code: 'INTERNAL_ERROR', retryable: true, message: msg },
        });
      }
    }
  );

  app.post(
    '/api/memories/invalidate-cache',
    requireAuth,
    auxRateLimiter,
    (req: AuthenticatedRequest, res: Response) => {
      invalidateUserMemoryCache(req.authUser!.uid);
      res.json({ invalidated: true });
    }
  );

  // Authenticated streaming chat endpoint (SSE) with intelligent fair-use quota & queuing
  app.post(
    '/api/chat',
    chatIpRateLimiter,
    requireAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      const requestId = createRequestId('chat');
      const startedAt = Date.now();
      const userId = req.authUser!.uid;
      const safeUid = toSafeUserId(userId);
      const activeCfg = quotaManager.getConfig();
      incrementEndpointCounter('chat');

      if (!activeCfg.aiGenerationEnabled) {
        res.status(503).json({
          error: {
            code: 'UNAVAILABLE',
            retryable: true,
            message: SERVICE_PAUSED_MESSAGE,
          },
        });
        return;
      }

      let messages: ChatMessagePayload[];
      let mode: GenerationMode = 'default';
      let conversationId = 'active';
      let detectedLanguage: string | undefined;
      let isIncognito = false;
      let userLocation: UserLocationPoint | undefined;

      try {
        const body = req.body as {
          messages?: unknown;
          mode?: unknown;
          conversationId?: unknown;
          detectedLanguage?: unknown;
          isIncognito?: unknown;
          userLocation?: unknown;
        };
        messages = validateChatMessages(body?.messages);
        if (body?.mode === 'continue') {
          mode = 'continue';
        }
        if (
          typeof body?.conversationId === 'string' &&
          SAFE_ID_REGEX.test(body.conversationId)
        ) {
          conversationId = body.conversationId;
        }
        if (
          typeof body?.detectedLanguage === 'string' &&
          body.detectedLanguage.trim().length > 0
        ) {
          detectedLanguage = body.detectedLanguage.trim().slice(0, 48);
        }
        if (body?.isIncognito === true) {
          isIncognito = true;
        }
        userLocation = parseValidCoordinates(body?.userLocation);
      } catch (err) {
        const apiErr =
          err instanceof AIProviderError
            ? err
            : new AIProviderError('VALIDATION', 'Invalid chat request.', 400, {
                retryable: false,
                errorSource: 'backend',
              });
        recordBackendError({
          requestId,
          endpoint: '/api/chat',
          code: apiErr.code,
          source: 'backend',
          httpStatus: apiErr.statusCode,
          summary: apiErr.message,
        });
        res.status(apiErr.statusCode).json({
          error: {
            code: apiErr.code,
            retryable: apiErr.retryable,
            message: apiErr.message,
          },
        });
        return;
      }

      const provider = getActiveAIProvider();
      if (!provider.isConfigured()) {
        recordBackendError({
          requestId,
          endpoint: '/api/chat',
          code: 'INVALID_CONFIG',
          source: 'backend',
          httpStatus: 503,
          summary: 'AI provider key is not configured.',
        });
        res.status(503).json({
          error: {
            code: 'INVALID_CONFIG',
            retryable: false,
            message:
              'AI service is not configured. Please set GEMINI_API_KEY in Settings > Secrets.',
          },
        });
        return;
      }

      const abortController = new AbortController();
      let timedOut = false;

      const timeoutId = setTimeout(() => {
        timedOut = true;
        abortController.abort();
      }, REQUEST_TIMEOUT_MS);

      res.on('close', () => {
        if (!res.writableEnded) {
          abortController.abort();
        }
      });

      const lastUserMessage =
        [...messages].reverse().find((m) => m.role === 'user') ?? messages[messages.length - 1];
      const estimatedInputTokens = messages.reduce(
        (s, m) => s + estimateTextTokens(m.content) + (m.attachmentIds?.length || 0) * 750,
        0
      );
      const fingerprintHash = quotaManager.computeRequestFingerprint({
        userId,
        conversationId,
        mode,
        lastUserMessage: lastUserMessage?.content || '',
        attachmentIds: lastUserMessage?.attachmentIds,
      });

      // Acquire fair-use quota lease (queues gracefully during traffic spikes, blocks duplicates & abuse)
      let lease: Awaited<ReturnType<typeof quotaManager.acquireLease>>;
      try {
        lease = await quotaManager.acquireLease({
          userId,
          endpoint: 'chat',
          estimatedTokens: Math.min(activeCfg.maxInputTokens, estimatedInputTokens) + 1200,
          fingerprintHash,
          signal: abortController.signal,
        });
      } catch (err) {
        clearTimeout(timeoutId);
        if (abortController.signal.aborted && !timedOut) {
          if (!res.writableEnded) res.end();
          return;
        }
        const apiErr =
          err instanceof AIProviderError
            ? err
            : new AIProviderError('RATE_LIMIT', 'The AI service is momentarily busy. Please retry.', 429, {
                retryable: true,
                retryAfterSec: 5,
                errorSource: 'backend',
              });
        if (apiErr.code === 'RATE_LIMIT' || apiErr.code === 'ABUSE_DETECTED') {
          incrementEndpointCounter('rate_limit');
        }
        if (apiErr.retryAfterSec) {
          res.setHeader('Retry-After', String(apiErr.retryAfterSec));
        }
        recordBackendError({
          requestId,
          endpoint: '/api/chat',
          code: apiErr.code,
          source: 'backend',
          httpStatus: apiErr.statusCode,
          summary: apiErr.message,
        });
        res.status(apiErr.statusCode).json({
          error: {
            code: apiErr.code,
            retryable: apiErr.retryable,
            retryAfterSec: apiErr.retryAfterSec,
            message: apiErr.message,
          },
        });
        return;
      }

      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();

      const writeEvent = (payload: Record<string, unknown>) => {
        if (!res.writableEnded) {
          res.write(`data: ${JSON.stringify(payload)}\n\n`);
        }
      };

      // Send immediate SSE meta frame so proxies know the stream is active
      writeEvent({ type: 'meta', requestId, model: NEXGPT_AI_MODEL });

      let completionStats: StreamCompletionStats = {
        model: NEXGPT_AI_MODEL,
        estimatedInputTokens,
        estimatedOutputTokens: 0,
        retryCount: 0,
        queuedWaitMs: lease.queuedWaitMs,
        contextSummarized: false,
      };
      let succeeded = false;

      try {
        // Persistent Cross-Chat Personal Memory: load user-isolated memories,
        // apply explicit memory commands (save/update/delete/clear), and select relevant context.
        let memoryContextBlock = '';
        if (req.authIdToken && mode !== 'continue') {
          try {
            const memoryResult = await processTurnMemoryAndBuildContext({
              uid: userId,
              idToken: req.authIdToken,
              conversationId,
              messages,
              isIncognito,
              signal: abortController.signal,
            });
            memoryContextBlock = memoryResult.promptBlock;
            if (memoryResult.event && !abortController.signal.aborted) {
              writeEvent({ type: 'memory_event', event: memoryResult.event });
            }
          } catch {
            // Never block chat streaming if memory retrieval hits a transient issue
          }
        }

        // Part M: Universal Link, PDF & Video Understanding (with 2h conversation-scoped TTL cache)
        const extraContextParts: string[] = [];
        let extraUserParts: Awaited<ReturnType<typeof processConversationUrls>>['extraUserParts'] = [];
        let enableUrlContext = false;

        if (mode !== 'continue' && lastUserMessage?.content) {
          const linkResult = await processConversationUrls({
            userId,
            conversationId: isIncognito ? `incognito_${conversationId}` : conversationId,
            userMessage: lastUserMessage.content,
            signal: abortController.signal,
            onStatus: (stage, message) => {
              if (!abortController.signal.aborted) {
                writeEvent({ type: 'status', stage, message });
              }
            },
          });

          if (linkResult.sources.length > 0 && !abortController.signal.aborted) {
            writeEvent({ type: 'link_sources', sources: linkResult.sources });
          }
          if (linkResult.extraSystemContext) {
            extraContextParts.push(linkResult.extraSystemContext);
          }
          extraUserParts = linkResult.extraUserParts;
          enableUrlContext = linkResult.enableUrlContext;
        }

        // Part L: Google Maps Platform, Location Awareness & Navigation Routing
        if (mode !== 'continue' && lastUserMessage?.content) {
          try {
            const mapsResult = await detectAndExecuteMapsIntent({
              message: lastUserMessage.content,
              userLocation,
              signal: abortController.signal,
              onStatus: (stage, message) => {
                if (!abortController.signal.aborted) {
                  writeEvent({ type: 'status', stage, message });
                }
              },
            });

            if (mapsResult.kind === 'location_required') {
              writeEvent({
                type: 'location_required',
                reason: mapsResult.reason,
                actionLabel: mapsResult.actionLabel,
                pendingQuery: mapsResult.pendingQuery,
              });
              writeEvent({
                type: 'delta',
                text: 'To help with that using your current location, please allow temporary location access below — or tell me the city or starting location you would like to use.',
              });
              succeeded = true;
              writeEvent({
                type: 'done',
                requestId,
                model: NEXGPT_AI_MODEL,
              });
              return;
            }

            if (mapsResult.kind === 'clarify_origin') {
              writeEvent({ type: 'delta', text: mapsResult.clarificationMessage });
              succeeded = true;
              writeEvent({
                type: 'done',
                requestId,
                model: NEXGPT_AI_MODEL,
              });
              return;
            }

            if (mapsResult.kind === 'resolved') {
              writeEvent({ type: 'map_data', mapData: mapsResult.mapData });
              extraContextParts.push(mapsResult.mapsContextForGemini);
            }
          } catch (mapsErr) {
            if (mapsErr instanceof MapsApiError) {
              if (mapsErr.code === 'GMP_QUOTA_EXCEEDED') {
                writeEvent({
                  type: 'maps_quota_exceeded',
                  message: mapsErr.message,
                });
              }
              extraContextParts.push(
                `=== GOOGLE MAPS SERVICE NOTICE ===\n${mapsErr.message} Explain this issue clearly to the user without fabricating any places, addresses, distances, or routes.\n=== END GOOGLE MAPS NOTICE ===`
              );
            }
          }
        }

        const latestCfg = quotaManager.getConfig();
        for await (const delta of provider.streamChat({
          messages,
          mode,
          userId,
          detectedLanguage,
          memoryContext: memoryContextBlock,
          extraSystemContext: extraContextParts.join('\n\n') || undefined,
          extraUserParts: extraUserParts.length > 0 ? extraUserParts : undefined,
          enableUrlContext,
          maxInputTokens: latestCfg.maxInputTokens,
          maxOutputTokens: latestCfg.maxOutputTokens,
          signal: abortController.signal,
          onStats: (stats) => {
            completionStats = {
              ...stats,
              queuedWaitMs: lease.queuedWaitMs,
            };
          },
        })) {
          if (abortController.signal.aborted) break;
          writeEvent({ type: 'delta', text: delta });
        }

        const completedAt = Date.now();
        const durationMs = completedAt - startedAt;

        if (timedOut) {
          recordBackendError({
            requestId,
            endpoint: '/api/chat',
            code: 'TIMEOUT',
            source: 'gemini',
            httpStatus: 504,
            summary: 'Upstream AI response timed out.',
          });
          recordStructuredRequestLog({
            requestId,
            conversationId,
            safeUserId: safeUid,
            endpoint: '/api/chat',
            model: completionStats.model,
            startedAt,
            completedAt,
            durationMs,
            status: 'error',
            httpStatus: 504,
            errorCategory: 'TIMEOUT',
            errorSource: 'gemini',
            estimatedInputTokens: completionStats.estimatedInputTokens,
            estimatedOutputTokens: completionStats.estimatedOutputTokens,
            retryCount: completionStats.retryCount,
            queuedWaitMs: lease.queuedWaitMs,
          });
          writeEvent({
            type: 'error',
            code: 'TIMEOUT',
            retryable: true,
            message: 'The response took too long and timed out. Please click Retry.',
          });
        } else if (abortController.signal.aborted) {
          succeeded = true;
          recordStructuredRequestLog({
            requestId,
            conversationId,
            safeUserId: safeUid,
            endpoint: '/api/chat',
            model: completionStats.model,
            startedAt,
            completedAt,
            durationMs,
            status: 'aborted',
            httpStatus: 200,
            errorCategory: null,
            errorSource: null,
            estimatedInputTokens: completionStats.estimatedInputTokens,
            estimatedOutputTokens: completionStats.estimatedOutputTokens,
            retryCount: completionStats.retryCount,
            queuedWaitMs: lease.queuedWaitMs,
          });
        } else {
          succeeded = true;
          recordStructuredRequestLog({
            requestId,
            conversationId,
            safeUserId: safeUid,
            endpoint: '/api/chat',
            model: completionStats.model,
            startedAt,
            completedAt,
            durationMs,
            status: 'success',
            httpStatus: 200,
            errorCategory: null,
            errorSource: null,
            estimatedInputTokens: completionStats.estimatedInputTokens,
            estimatedOutputTokens: completionStats.estimatedOutputTokens,
            retryCount: completionStats.retryCount,
            queuedWaitMs: lease.queuedWaitMs,
          });
          writeEvent({
            type: 'done',
            requestId,
            model: completionStats.model,
          });
        }
      } catch (err) {
        const completedAt = Date.now();
        const durationMs = completedAt - startedAt;

        if (timedOut) {
          recordBackendError({
            requestId,
            endpoint: '/api/chat',
            code: 'TIMEOUT',
            source: 'gemini',
            httpStatus: 504,
            summary: 'Upstream AI response timed out.',
          });
          writeEvent({
            type: 'error',
            code: 'TIMEOUT',
            retryable: true,
            message: 'The response took too long and timed out. Please click Retry.',
          });
        } else if (!abortController.signal.aborted) {
          const apiErr =
            err instanceof AIProviderError
              ? err
              : new AIProviderError(
                  'UPSTREAM_ERROR',
                  'The AI service connection was interrupted. Please click Retry.',
                  502,
                  { retryable: true, errorSource: 'gemini' }
                );

          recordBackendError({
            requestId,
            endpoint: '/api/chat',
            code: apiErr.code,
            source: apiErr.errorSource,
            httpStatus: apiErr.statusCode,
            summary: apiErr.message,
          });

          recordStructuredRequestLog({
            requestId,
            conversationId,
            safeUserId: safeUid,
            endpoint: '/api/chat',
            model: completionStats.model,
            startedAt,
            completedAt,
            durationMs,
            status: 'error',
            httpStatus: apiErr.statusCode,
            errorCategory: apiErr.code,
            errorSource: apiErr.errorSource,
            estimatedInputTokens: completionStats.estimatedInputTokens,
            estimatedOutputTokens: completionStats.estimatedOutputTokens,
            retryCount: completionStats.retryCount,
            queuedWaitMs: lease.queuedWaitMs,
          });

          writeEvent({
            type: 'error',
            code: apiErr.code,
            retryable: apiErr.retryable,
            retryAfterSec: apiErr.retryAfterSec,
            message: apiErr.message,
          });
        }
      } finally {
        clearTimeout(timeoutId);
        lease.complete({
          inputTokens: completionStats.actualInputTokens ?? completionStats.estimatedInputTokens,
          outputTokens: completionStats.actualOutputTokens ?? completionStats.estimatedOutputTokens,
          succeeded,
        });
        if (!res.writableEnded) {
          res.end();
        }
      }
    }
  );

  // Authenticated conversation title endpoint (avoids unnecessary API calls for short prompts or busy windows)
  app.post(
    '/api/title',
    requireAuth,
    auxRateLimiter,
    async (req: AuthenticatedRequest, res: Response) => {
      incrementEndpointCounter('title');

      const rawMessage = (req.body as { message?: unknown })?.message;
      if (typeof rawMessage !== 'string' || !rawMessage.trim()) {
        res.status(400).json({
          error: {
            code: 'VALIDATION',
            retryable: false,
            message: 'A user message is required to generate a title.',
          },
        });
        return;
      }

      const cleanedMessage = rawMessage.trim().slice(0, 1000);
      const wordCount = cleanedMessage.split(/\s+/).filter(Boolean).length;
      const provider = getActiveAIProvider();

      // Avoid unnecessary Gemini API calls for short/self-descriptive messages or when traffic is elevated
      if (
        cleanedMessage.length <= 55 ||
        wordCount <= 7 ||
        !provider.isConfigured() ||
        !quotaManager.hasHeadroomForOptionalCall()
      ) {
        res.json({ title: buildFallbackTitle(cleanedMessage) });
        return;
      }

      const abortController = new AbortController();
      const timeoutId = setTimeout(() => abortController.abort(), 12_000);
      let titleLease: Awaited<ReturnType<typeof quotaManager.acquireLease>> | null = null;

      try {
        titleLease = await quotaManager.acquireLease({
          userId: req.authUser!.uid,
          endpoint: 'title',
          estimatedTokens: 180,
          signal: abortController.signal,
        });

        const generated = await provider.generateTitle(
          cleanedMessage,
          abortController.signal
        );
        titleLease.complete({
          inputTokens: generated.inputTokens,
          outputTokens: generated.outputTokens,
          succeeded: Boolean(generated.title),
        });
        res.json({ title: generated.title || buildFallbackTitle(cleanedMessage) });
      } catch {
        titleLease?.complete({ inputTokens: 0, outputTokens: 0, succeeded: false });
        res.json({ title: buildFallbackTitle(cleanedMessage) });
      } finally {
        clearTimeout(timeoutId);
      }
    }
  );

  // Unknown API route handler
  app.all('/api/*', (_req, res) => {
    res.status(404).json({
      error: { code: 'VALIDATION', retryable: false, message: 'API endpoint not found.' },
    });
  });

  return app;
}

async function startServer() {
  const app = await createNexGPTApp();

  if (!IS_PRODUCTION) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`NexGPT AI v${APP_VERSION} server listening on http://0.0.0.0:${PORT}`);
  });
}

if (process.env.NEXGPT_SKIP_LISTEN !== '1') {
  startServer().catch((err) => {
    console.error(
      'Failed to start NexGPT AI server:',
      err instanceof Error ? err.message : 'Unknown error'
    );
    process.exit(1);
  });
}
