import crypto from 'crypto';

export type ErrorSourceCategory = 'gemini' | 'backend' | 'attachment' | 'auth';

export interface StructuredRequestLog {
  requestId: string;
  conversationId: string;
  safeUserId: string;
  endpoint: string;
  model: string;
  startedAt: number;
  completedAt: number;
  durationMs: number;
  status: 'success' | 'error' | 'aborted';
  httpStatus: number;
  errorCategory: string | null;
  errorSource: ErrorSourceCategory | null;
  estimatedInputTokens: number;
  estimatedOutputTokens: number;
  retryCount: number;
  queuedWaitMs?: number;
}

export interface BackendErrorEntry {
  id: string;
  requestId: string;
  timestamp: number;
  endpoint: string;
  code: string;
  source: ErrorSourceCategory;
  httpStatus: number;
  summary: string;
}

const MAX_RECENT_LOGS = 60;
const MAX_RECENT_ERRORS = 40;

const metricsState = {
  totalChatRequests: 0,
  totalTitleRequests: 0,
  totalUploadRequests: 0,
  totalTranscribeRequests: 0,
  totalFailedRequests: 0,
  rateLimitedRequests: 0,
  geminiFailures: 0,
  backendFailures: 0,
  attachmentFailures: 0,
  attachmentUploadSuccesses: 0,
  attachmentUploadFailures: 0,
  completedChatCount: 0,
  totalChatDurationMs: 0,
  errorCategoryCounts: {} as Record<string, number>,
  recentErrors: [] as BackendErrorEntry[],
  recentRequestLogs: [] as StructuredRequestLog[],
};

export function createRequestId(prefix = 'req'): string {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

/**
 * Produces a privacy-safe, non-reversible short identifier from a Firebase UID.
 * Never logs raw PII, emails, tokens, or message contents.
 */
export function toSafeUserId(uid?: string): string {
  if (!uid || typeof uid !== 'string') return 'anon';
  return `usr_${crypto.createHash('sha256').update(uid).digest('hex').slice(0, 10)}`;
}

export function incrementEndpointCounter(
  endpoint: 'chat' | 'title' | 'upload' | 'transcribe' | 'rate_limit'
): void {
  switch (endpoint) {
    case 'chat':
      metricsState.totalChatRequests += 1;
      break;
    case 'title':
      metricsState.totalTitleRequests += 1;
      break;
    case 'upload':
      metricsState.totalUploadRequests += 1;
      break;
    case 'transcribe':
      metricsState.totalTranscribeRequests += 1;
      break;
    case 'rate_limit':
      metricsState.rateLimitedRequests += 1;
      break;
  }
}

export function recordAttachmentOutcome(success: boolean): void {
  if (success) {
    metricsState.attachmentUploadSuccesses += 1;
  } else {
    metricsState.attachmentUploadFailures += 1;
    metricsState.attachmentFailures += 1;
  }
}

export function recordBackendError(params: {
  requestId?: string;
  endpoint: string;
  code: string;
  source?: ErrorSourceCategory;
  httpStatus?: number;
  summary: string;
}): void {
  const source = params.source ?? 'backend';
  metricsState.totalFailedRequests += 1;
  if (source === 'gemini') {
    metricsState.geminiFailures += 1;
  } else if (source === 'attachment') {
    metricsState.attachmentFailures += 1;
  } else {
    metricsState.backendFailures += 1;
  }

  metricsState.errorCategoryCounts[params.code] =
    (metricsState.errorCategoryCounts[params.code] || 0) + 1;

  metricsState.recentErrors.unshift({
    id: `${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`,
    requestId: params.requestId || createRequestId('err'),
    timestamp: Date.now(),
    endpoint: params.endpoint,
    code: params.code,
    source,
    httpStatus: params.httpStatus ?? 500,
    summary: params.summary.slice(0, 220),
  });

  if (metricsState.recentErrors.length > MAX_RECENT_ERRORS) {
    metricsState.recentErrors.length = MAX_RECENT_ERRORS;
  }
}

export function recordStructuredRequestLog(entry: StructuredRequestLog): void {
  if (entry.endpoint === '/api/chat' && entry.status === 'success' && entry.durationMs > 0) {
    metricsState.completedChatCount += 1;
    metricsState.totalChatDurationMs += entry.durationMs;
  }

  metricsState.recentRequestLogs.unshift(entry);
  if (metricsState.recentRequestLogs.length > MAX_RECENT_LOGS) {
    metricsState.recentRequestLogs.length = MAX_RECENT_LOGS;
  }
}

export function getDiagnosticsSnapshot() {
  const totalAttachmentAttempts =
    metricsState.attachmentUploadSuccesses + metricsState.attachmentUploadFailures;
  const attachmentFailureRatePct =
    totalAttachmentAttempts > 0
      ? Number(
          ((metricsState.attachmentUploadFailures / totalAttachmentAttempts) * 100).toFixed(1)
        )
      : 0;

  const avgResponseTimeMs =
    metricsState.completedChatCount > 0
      ? Math.round(metricsState.totalChatDurationMs / metricsState.completedChatCount)
      : 0;

  return {
    totalChatRequests: metricsState.totalChatRequests,
    totalTitleRequests: metricsState.totalTitleRequests,
    totalUploadRequests: metricsState.totalUploadRequests,
    totalTranscribeRequests: metricsState.totalTranscribeRequests,
    totalFailedRequests: metricsState.totalFailedRequests,
    rateLimitedRequests: metricsState.rateLimitedRequests,
    geminiFailures: metricsState.geminiFailures,
    backendFailures: metricsState.backendFailures,
    attachmentFailures: metricsState.attachmentFailures,
    attachmentUploadSuccesses: metricsState.attachmentUploadSuccesses,
    attachmentUploadFailures: metricsState.attachmentUploadFailures,
    attachmentFailureRatePct,
    avgResponseTimeMs,
    errorCategoryCounts: { ...metricsState.errorCategoryCounts },
    recentErrors: metricsState.recentErrors,
    recentRequestLogs: metricsState.recentRequestLogs.slice(0, 25),
  };
}
