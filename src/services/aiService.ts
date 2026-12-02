import { auth } from '../lib/firebase';
import type {
  AdminQuotaConfig,
  AdminServerMetrics,
  LinkSourceItem,
  LocationPermissionPrompt,
  MapDataPayload,
  MapStopPoint,
  MapTravelMode,
  MemoryCategory,
  MemoryTurnEvent,
  MessageAttachmentSummary,
  QuotaLiveSnapshot,
  UserLocationPoint,
  UserMemory,
} from '../types/chat';

export interface ApiChatMessage {
  role: 'user' | 'assistant';
  content: string;
  attachmentIds?: string[];
}

export type StreamMode = 'default' | 'continue';

export class AIServiceError extends Error {
  public readonly code: string;
  public readonly retryable: boolean;
  public readonly retryAfterSec?: number;

  constructor(code: string, message: string, retryable = true, retryAfterSec?: number) {
    super(message);
    this.name = 'AIServiceError';
    this.code = code;
    this.retryable = retryable;
    this.retryAfterSec = retryAfterSec;
  }
}

export interface StreamChatParams {
  messages: ApiChatMessage[];
  conversationId?: string | null;
  mode?: StreamMode;
  detectedLanguage?: string | null;
  isIncognito?: boolean;
  userLocation?: UserLocationPoint;
  signal?: AbortSignal;
  onDelta: (chunk: string) => void;
  onStatus?: (message: string, stage?: string) => void;
  onMemoryEvent?: (event: MemoryTurnEvent) => void;
  onMapData?: (mapData: MapDataPayload) => void;
  onLinkSources?: (sources: LinkSourceItem[]) => void;
  onLocationRequired?: (prompt: LocationPermissionPrompt) => void;
}

export interface StreamChatResult {
  text: string;
  model: string;
  requestId?: string;
}

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/+$/, '');
const MAX_CLIENT_CHAT_RETRIES = 2;

function apiUrl(path: string): string {
  return `${API_BASE_URL}${path}`;
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function getAuthHeaders(
  extra: Record<string, string> = {},
  forceRefresh = false
): Promise<Record<string, string>> {
  const user = auth.currentUser;
  if (!user) {
    throw new AIServiceError(
      'UNAUTHORIZED',
      'Your session has expired. Please sign in to continue.',
      false
    );
  }
  const token = await user.getIdToken(forceRefresh);
  return {
    ...extra,
    Authorization: `Bearer ${token}`,
  };
}

function getFriendlyNetworkError(error: unknown): AIServiceError {
  if (error instanceof AIServiceError) {
    return error;
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return new AIServiceError(
      'OFFLINE',
      'Your internet connection was interrupted. Please reconnect and click Retry.',
      true
    );
  }
  return new AIServiceError(
    'NETWORK',
    'Your internet connection was interrupted. Please check your connection and click Retry.',
    true
  );
}

function classifyHttpErrorResponse(
  status: number,
  parsedError?: {
    code?: string;
    message?: string;
    retryable?: boolean;
    retryAfterSec?: number;
  },
  retryAfterHeader?: string | null
): AIServiceError {
  const headerSec = retryAfterHeader ? parseInt(retryAfterHeader, 10) : undefined;
  const retryAfterSec =
    parsedError?.retryAfterSec ??
    (headerSec && Number.isFinite(headerSec) ? headerSec : undefined);

  if (parsedError?.code && parsedError?.message) {
    const isPermanent =
      parsedError.code === 'VALIDATION' ||
      parsedError.code === 'INVALID_CONFIG' ||
      parsedError.code === 'UNAUTHORIZED' ||
      parsedError.code === 'FORBIDDEN' ||
      parsedError.code === 'PAYLOAD_TOO_LARGE' ||
      parsedError.code === 'QUOTA_EXCEEDED' ||
      parsedError.code === 'SPENDING_CEILING_REACHED' ||
      parsedError.code === 'DUPLICATE_REQUEST' ||
      parsedError.code === 'MODEL_UNAVAILABLE';
    return new AIServiceError(
      parsedError.code,
      parsedError.message,
      parsedError.retryable ?? !isPermanent,
      retryAfterSec
    );
  }

  switch (status) {
    case 400:
      return new AIServiceError(
        'VALIDATION',
        'The request could not be processed due to invalid input. Please review your message and try again.',
        false
      );
    case 401:
      return new AIServiceError(
        'UNAUTHORIZED',
        'Your session has expired. Please sign in again.',
        false
      );
    case 403:
      return new AIServiceError(
        'FORBIDDEN',
        'Access was denied or API quota permissions are restricted.',
        false
      );
    case 404:
      return new AIServiceError(
        'MODEL_UNAVAILABLE',
        'The requested AI model or endpoint is currently unavailable. Please retry.',
        true
      );
    case 408:
    case 504:
      return new AIServiceError(
        'TIMEOUT',
        'The AI request timed out. Please click Retry.',
        true
      );
    case 413:
      return new AIServiceError(
        'PAYLOAD_TOO_LARGE',
        'File is too large. Please select a smaller file.',
        false
      );
    case 429:
      return new AIServiceError(
        'RATE_LIMIT',
        retryAfterSec
          ? `High request volume detected. Please wait ${retryAfterSec} seconds and click Retry.`
          : 'The AI service is temporarily rate-limited. Please wait a moment and click Retry.',
        true,
        retryAfterSec ?? 5
      );
    case 500:
      return new AIServiceError(
        'INTERNAL_ERROR',
        'The server encountered an internal error. Please click Retry.',
        true
      );
    case 502:
      return new AIServiceError(
        'UPSTREAM_ERROR',
        'The upstream AI service returned an invalid response. Please click Retry.',
        true
      );
    case 503:
      return new AIServiceError(
        'UNAVAILABLE',
        'The AI service is temporarily busy. Please wait a moment and click Retry.',
        true,
        retryAfterSec ?? 4
      );
    default:
      return new AIServiceError(
        'UNAVAILABLE',
        'Could not complete the request right now. Please click Retry.',
        true
      );
  }
}

export async function streamChatResponse({
  messages,
  conversationId,
  mode = 'default',
  detectedLanguage,
  isIncognito = false,
  userLocation,
  signal,
  onDelta,
  onStatus,
  onMemoryEvent,
  onMapData,
  onLinkSources,
  onLocationRequired,
}: StreamChatParams): Promise<StreamChatResult> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new AIServiceError(
      'OFFLINE',
      'Your internet connection was interrupted. Please reconnect and click Retry.',
      true
    );
  }

  let attempt = 0;
  let forceTokenRefresh = false;

  while (true) {
    let emittedAnyDelta = false;
    let receivedAuxEvent = false;
    let fullText = '';
    let resolvedModel = 'gemini-3.5-flash-lite';
    let requestId: string | undefined;

    try {
      const headers = await getAuthHeaders(
        {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
        forceTokenRefresh
      );
      forceTokenRefresh = false;

      const response = await fetch(apiUrl('/api/chat'), {
        method: 'POST',
        headers,
        body: JSON.stringify({
          messages,
          mode,
          conversationId: conversationId || undefined,
          detectedLanguage: detectedLanguage || undefined,
          isIncognito,
          userLocation: userLocation || undefined,
        }),
        signal,
      });

      if (!response.ok) {
        // Automatic one-time token refresh on 401
        if (response.status === 401 && attempt === 0 && auth.currentUser) {
          forceTokenRefresh = true;
          attempt += 1;
          continue;
        }

        let parsedErr:
          | {
              code?: string;
              message?: string;
              retryable?: boolean;
              retryAfterSec?: number;
            }
          | undefined;
        try {
          const data = (await response.json()) as {
            error?: {
              code?: string;
              message?: string;
              retryable?: boolean;
              retryAfterSec?: number;
            };
          };
          parsedErr = data?.error;
        } catch {
          // Non-JSON error body
        }

        throw classifyHttpErrorResponse(
          response.status,
          parsedErr,
          response.headers.get('Retry-After')
        );
      }

      if (!response.body) {
        throw new AIServiceError(
          'EMPTY_RESPONSE',
          'The server returned an empty response stream. Please click Retry.',
          true
        );
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      const processEventBlock = (block: string) => {
        const lines = block.split('\n');
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;
          const jsonStr = trimmed.slice(5).trim();
          if (!jsonStr) continue;

          let event: {
            type?: string;
            text?: string;
            stage?: string;
            code?: string;
            message?: string;
            model?: string;
            requestId?: string;
            retryable?: boolean;
            retryAfterSec?: number;
            event?: MemoryTurnEvent;
            mapData?: MapDataPayload;
            sources?: LinkSourceItem[];
            reason?: string;
            actionLabel?: string;
            pendingQuery?: string;
          };
          try {
            event = JSON.parse(jsonStr);
          } catch {
            continue;
          }

          if (event.type === 'meta' && typeof event.requestId === 'string') {
            requestId = event.requestId;
          } else if (event.type === 'memory_event' && event.event) {
            onMemoryEvent?.(event.event);
          } else if (event.type === 'status' && typeof event.message === 'string') {
            receivedAuxEvent = true;
            onStatus?.(event.message, event.stage);
          } else if (event.type === 'map_data' && event.mapData) {
            receivedAuxEvent = true;
            onMapData?.(event.mapData);
          } else if (event.type === 'link_sources' && Array.isArray(event.sources)) {
            receivedAuxEvent = true;
            onLinkSources?.(event.sources);
          } else if (event.type === 'location_required' && typeof event.reason === 'string') {
            receivedAuxEvent = true;
            onLocationRequired?.({
              reason: event.reason,
              actionLabel: event.actionLabel || 'Allow Location Access',
              pendingQuery: event.pendingQuery || '',
            });
          } else if (event.type === 'maps_quota_exceeded') {
            if (typeof window !== 'undefined') {
              window.dispatchEvent(
                new CustomEvent('gmp-quota-exceeded', {
                  detail: { reason: event.message || 'Maps API quota exceeded' },
                })
              );
            }
          } else if (event.type === 'delta' && typeof event.text === 'string') {
            emittedAnyDelta = true;
            fullText += event.text;
            onDelta(event.text);
          } else if (event.type === 'done') {
            if (typeof event.model === 'string') {
              resolvedModel = event.model;
            }
            if (typeof event.requestId === 'string') {
              requestId = event.requestId;
            }
          } else if (event.type === 'error') {
            const code = event.code || 'UNAVAILABLE';
            const message =
              event.message || 'An error occurred while generating the response.';
            const isPermanent =
              code === 'INVALID_CONFIG' ||
              code === 'UNAUTHORIZED' ||
              code === 'FORBIDDEN' ||
              code === 'VALIDATION' ||
              code === 'PAYLOAD_TOO_LARGE' ||
              code === 'QUOTA_EXCEEDED' ||
              code === 'SPENDING_CEILING_REACHED' ||
              code === 'DUPLICATE_REQUEST' ||
              code === 'MODEL_UNAVAILABLE';
            throw new AIServiceError(
              code,
              message,
              event.retryable ?? !isPermanent,
              event.retryAfterSec
            );
          }
        }
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const blocks = buffer.split('\n\n');
        buffer = blocks.pop() ?? '';
        for (const block of blocks) {
          processEventBlock(block);
        }
      }

      if (buffer.trim()) {
        processEventBlock(buffer);
      }

      if (!fullText.trim() && !signal?.aborted) {
        throw new AIServiceError(
          'EMPTY_RESPONSE',
          'No response was generated. Please click Retry to send your message again.',
          true
        );
      }

      return {
        text: fullText,
        model: resolvedModel,
        requestId,
      };
    } catch (error) {
      if (signal?.aborted) {
        return { text: fullText, model: resolvedModel, requestId };
      }

      const serviceErr =
        error instanceof AIServiceError ? error : getFriendlyNetworkError(error);

      if (
        !emittedAnyDelta &&
        !receivedAuxEvent &&
        serviceErr.retryable &&
        serviceErr.code !== 'ABUSE_DETECTED' &&
        serviceErr.code !== 'DUPLICATE_REQUEST' &&
        attempt < MAX_CLIENT_CHAT_RETRIES
      ) {
        attempt += 1;
        const baseDelayMs = serviceErr.retryAfterSec
          ? Math.min(serviceErr.retryAfterSec * 1000, 10_000)
          : 700 * Math.pow(2, attempt - 1);
        const jitterMs = Math.floor(Math.random() * 300);
        await sleepWithAbort(baseDelayMs + jitterMs, signal);
        if (signal?.aborted) {
          return { text: fullText, model: resolvedModel, requestId };
        }
        continue;
      }

      throw serviceErr;
    }
  }
}

/**
 * Extracts video duration and up to 4 representative JPEG frames on the client
 * for video preview and fallback frame-assisted video understanding.
 */
export async function extractVideoMetadataAndFrames(file: File): Promise<{
  durationSec: number;
  thumbnailDataUrl?: string;
  extractedFrames: Array<{
    timestampSec: number;
    mimeType: string;
    base64Data: string;
  }>;
}> {
  return new Promise((resolve) => {
    if (typeof document === 'undefined') {
      resolve({ durationSec: 0, extractedFrames: [] });
      return;
    }

    const objectUrl = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;

    let settled = false;
    const finish = (result: {
      durationSec: number;
      thumbnailDataUrl?: string;
      extractedFrames: Array<{
        timestampSec: number;
        mimeType: string;
        base64Data: string;
      }>;
    }) => {
      if (settled) return;
      settled = true;
      URL.revokeObjectURL(objectUrl);
      resolve(result);
    };

    const timeoutId = setTimeout(() => {
      finish({ durationSec: 0, extractedFrames: [] });
    }, 8000);

    video.onerror = () => {
      clearTimeout(timeoutId);
      finish({ durationSec: 0, extractedFrames: [] });
    };

    video.onloadedmetadata = async () => {
      const durationSec = Number.isFinite(video.duration) ? video.duration : 0;
      if (durationSec <= 0 || video.videoWidth <= 0) {
        clearTimeout(timeoutId);
        finish({ durationSec: Math.max(0, durationSec), extractedFrames: [] });
        return;
      }

      const canvas = document.createElement('canvas');
      const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight, 1));
      canvas.width = Math.max(120, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(90, Math.round(video.videoHeight * scale));
      const ctx = canvas.getContext('2d');

      const samplePoints = [0.1, 0.35, 0.65, 0.9].map((ratio) =>
        Math.min(Math.max(0.1, durationSec * ratio), Math.max(0.1, durationSec - 0.1))
      );

      const frames: Array<{
        timestampSec: number;
        mimeType: string;
        base64Data: string;
      }> = [];

      for (const ts of samplePoints) {
        try {
          await new Promise<void>((resSeek) => {
            const onSeeked = () => {
              video.removeEventListener('seeked', onSeeked);
              resSeek();
            };
            video.addEventListener('seeked', onSeeked);
            video.currentTime = ts;
          });
          if (ctx) {
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            const dataUrl = canvas.toDataURL('image/jpeg', 0.78);
            frames.push({
              timestampSec: ts,
              mimeType: 'image/jpeg',
              base64Data: dataUrl,
            });
          }
        } catch {
          // Ignore single frame seek failure
        }
      }

      clearTimeout(timeoutId);
      finish({
        durationSec,
        thumbnailDataUrl: frames[0]?.base64Data,
        extractedFrames: frames,
      });
    };

    video.src = objectUrl;
  });
}

export function readFileAsBase64(
  file: Blob,
  onReadProgress?: (pct: number) => void
): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onprogress = (ev) => {
      if (ev.lengthComputable && onReadProgress) {
        onReadProgress(Math.round((ev.loaded / ev.total) * 35));
      }
    };
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Failed to read file.'));
      }
    };
    reader.onerror = () => reject(new Error('Could not read the selected file.'));
    reader.readAsDataURL(file);
  });
}

// Client-side upload deduplication cache so identical files are never redundantly re-uploaded
const uploadedAttachmentCache = new Map<string, MessageAttachmentSummary>();

function buildFileCacheKey(file: File, conversationId?: string | null): string {
  return `${conversationId || 'global'}:${file.name}:${file.size}:${file.lastModified}`;
}

function sendSingleXhrUpload(params: {
  url: string;
  headers: Record<string, string>;
  body: Document | XMLHttpRequestBodyInit;
  signal?: AbortSignal;
  onUploadBytesProgress?: (loaded: number, total: number) => void;
  onUploadBytesComplete?: () => void;
}): Promise<{ status: number; responseText: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();

    const onAbortSignal = () => {
      try {
        xhr.abort();
      } catch {
        // Ignore
      }
      reject(new AIServiceError('ABORTED', 'Upload cancelled.', false));
    };

    if (params.signal) {
      if (params.signal.aborted) {
        onAbortSignal();
        return;
      }
      params.signal.addEventListener('abort', onAbortSignal, { once: true });
    }

    xhr.open('POST', params.url, true);
    xhr.timeout = 120_000;

    Object.entries(params.headers).forEach(([k, v]) => {
      xhr.setRequestHeader(k, v);
    });

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && params.onUploadBytesProgress) {
        params.onUploadBytesProgress(ev.loaded, ev.total);
      }
    };

    xhr.upload.onload = () => {
      params.onUploadBytesComplete?.();
    };

    xhr.onload = () => {
      params.signal?.removeEventListener('abort', onAbortSignal);
      resolve({ status: xhr.status, responseText: xhr.responseText || '{}' });
    };

    xhr.ontimeout = () => {
      params.signal?.removeEventListener('abort', onAbortSignal);
      reject(
        new AIServiceError(
          'TIMEOUT',
          'Upload interrupted. Retry.',
          true
        )
      );
    };

    xhr.onerror = () => {
      params.signal?.removeEventListener('abort', onAbortSignal);
      reject(
        new AIServiceError(
          'NETWORK',
          'Upload interrupted. Retry.',
          true
        )
      );
    };

    xhr.send(params.body);
  });
}

/**
 * Multi-stage attachment upload with direct binary transfer and automatic resumable
 * chunked uploading for large PDFs and media (> 4 MB).
 * Emits exact, truthful stages without artificial stalling timers:
 *   - Preparing attachment
 *   - Uploading
 *   - Uploaded
 *   - Processing document
 *   - Ready to send
 */
export async function uploadMultimodalAttachment(params: {
  file: File;
  conversationId?: string | null;
  videoDurationSec?: number;
  extractedFrames?: Array<{
    timestampSec: number;
    mimeType: string;
    base64Data: string;
  }>;
  signal?: AbortSignal;
  onProgress?: (percent: number, stageLabel: string) => void;
}): Promise<MessageAttachmentSummary> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new AIServiceError(
      'OFFLINE',
      'Upload interrupted. Retry.',
      true
    );
  }

  const file = params.file;
  if (file.size === 0) {
    throw new AIServiceError(
      'VALIDATION',
      'Unsupported PDF format. The selected file is empty (0 bytes).',
      false
    );
  }

  // Configurable category limits aligned with backend capabilities:
  // Images: 20 MB | Videos: 35 MB | PDFs & Documents: 60 MB
  const lowerName = file.name.toLowerCase();
  const isImage =
    file.type.startsWith('image/') ||
    /\.(jpg|jpeg|png|webp|heic|heif)$/i.test(lowerName);
  const isVideo =
    file.type.startsWith('video/') || /\.(mp4|mov|webm)$/i.test(lowerName);

  const maxBytes = isImage
    ? 20 * 1024 * 1024
    : isVideo
    ? 35 * 1024 * 1024
    : 60 * 1024 * 1024;

  if (file.size > maxBytes) {
    const fileSizeMb = (file.size / (1024 * 1024)).toFixed(1);
    const limitMb = Math.round(maxBytes / (1024 * 1024));
    throw new AIServiceError(
      'PAYLOAD_TOO_LARGE',
      isImage
        ? `Image (${fileSizeMb} MB) exceeds the configured ${limitMb} MB upload limit.`
        : isVideo
        ? `Video (${fileSizeMb} MB) exceeds the configured ${limitMb} MB upload limit.`
        : `PDF exceeds the configured ${limitMb} MB upload limit (${fileSizeMb} MB selected).`,
      false
    );
  }

  params.onProgress?.(5, 'Preparing attachment');

  // Check client-side deduplication cache
  const cacheKey = buildFileCacheKey(file, params.conversationId);
  const cached = uploadedAttachmentCache.get(cacheKey);
  if (cached) {
    params.onProgress?.(100, 'Ready to send');
    return cached;
  }

  const useJsonWithFrames =
    isVideo &&
    Array.isArray(params.extractedFrames) &&
    params.extractedFrames.length > 0 &&
    file.size > 14 * 1024 * 1024;

  const CHUNK_THRESHOLD_BYTES = 4 * 1024 * 1024; // 4 MB
  const CHUNK_SIZE_BYTES = 3.5 * 1024 * 1024; // 3.5 MB per binary chunk

  // Path A: Resumable chunked binary upload for large PDFs, documents, and videos (> 4 MB)
  if (!useJsonWithFrames && file.size > CHUNK_THRESHOLD_BYTES) {
    const totalChunks = Math.ceil(file.size / CHUNK_SIZE_BYTES);
    const uploadId = `upl_${Date.now().toString(36)}_${Math.random()
      .toString(36)
      .slice(2, 9)}`;

    for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
      const startByte = chunkIndex * CHUNK_SIZE_BYTES;
      const endByte = Math.min(file.size, startByte + CHUNK_SIZE_BYTES);
      const chunkBlob = file.slice(startByte, endByte);
      const isFinalChunk = chunkIndex === totalChunks - 1;

      const extraHeaders: Record<string, string> = {
        'Content-Type': 'application/octet-stream',
        'X-Upload-Id': uploadId,
        'X-Chunk-Index': String(chunkIndex),
        'X-Total-Chunks': String(totalChunks),
        'X-File-Name': encodeURIComponent(file.name),
        'X-Mime-Type': file.type || 'application/pdf',
      };
      if (params.conversationId) {
        extraHeaders['X-Conversation-Id'] = params.conversationId;
      }
      if (
        typeof params.videoDurationSec === 'number' &&
        Number.isFinite(params.videoDurationSec)
      ) {
        extraHeaders['X-Video-Duration'] = String(params.videoDurationSec);
      }

      const headers = await getAuthHeaders(extraHeaders);

      // Automatic per-chunk retry (up to 2 retries on transient network failure)
      let chunkAttempt = 0;
      let chunkResponse: { status: number; responseText: string } | null = null;

      while (true) {
        try {
          chunkResponse = await sendSingleXhrUpload({
            url: apiUrl('/api/attachments/upload-chunk'),
            headers,
            body: chunkBlob,
            signal: params.signal,
            onUploadBytesProgress: (loaded) => {
              const totalUploadedSoFar = startByte + loaded;
              const ratio = Math.min(1, totalUploadedSoFar / Math.max(1, file.size));
              const pct = Math.min(82, Math.max(10, Math.round(10 + ratio * 72)));
              params.onProgress?.(pct, 'Uploading');
            },
            onUploadBytesComplete: () => {
              if (isFinalChunk) {
                params.onProgress?.(86, 'Uploaded');
                params.onProgress?.(92, 'Processing document');
              }
            },
          });
          break;
        } catch (chunkErr) {
          if (
            params.signal?.aborted ||
            chunkAttempt >= 2 ||
            (chunkErr instanceof AIServiceError && !chunkErr.retryable)
          ) {
            throw chunkErr;
          }
          chunkAttempt += 1;
          await sleepWithAbort(500 * chunkAttempt, params.signal);
        }
      }

      let parsed: {
        completed?: boolean;
        attachment?: MessageAttachmentSummary;
        error?: { code?: string; message?: string; retryable?: boolean };
      } = {};
      try {
        parsed = JSON.parse(chunkResponse.responseText);
      } catch {
        throw classifyHttpErrorResponse(chunkResponse.status);
      }

      if (chunkResponse.status < 200 || chunkResponse.status >= 300) {
        throw classifyHttpErrorResponse(chunkResponse.status, parsed.error);
      }

      if (isFinalChunk && parsed.attachment) {
        uploadedAttachmentCache.set(cacheKey, parsed.attachment);
        params.onProgress?.(100, 'Ready to send');
        return parsed.attachment;
      }
    }

    throw new AIServiceError(
      'VALIDATION',
      'Document upload completed, but final processing confirmation was not received. Please tap Retry.',
      true
    );
  }

  // Path B: Direct single-request upload for standard files (<= 4 MB) or frame-extracted video JSON
  let headers: Record<string, string>;
  let bodyToSend: Document | XMLHttpRequestBodyInit;

  params.onProgress?.(10, 'Uploading');

  if (useJsonWithFrames) {
    headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
    const base64Data = await readFileAsBase64(file, (pct) => {
      params.onProgress?.(Math.max(10, Math.min(35, pct)), 'Uploading');
    });
    bodyToSend = JSON.stringify({
      conversationId: params.conversationId || undefined,
      fileName: file.name,
      mimeType: file.type || '',
      fileSize: file.size,
      base64Data,
      videoDurationSec: params.videoDurationSec,
      extractedFrames: params.extractedFrames,
    });
  } else {
    const extraHeaders: Record<string, string> = {
      'Content-Type': 'application/octet-stream',
      'X-File-Name': encodeURIComponent(file.name),
      'X-Mime-Type': file.type || 'application/octet-stream',
    };
    if (params.conversationId) {
      extraHeaders['X-Conversation-Id'] = params.conversationId;
    }
    if (
      typeof params.videoDurationSec === 'number' &&
      Number.isFinite(params.videoDurationSec)
    ) {
      extraHeaders['X-Video-Duration'] = String(params.videoDurationSec);
    }
    headers = await getAuthHeaders(extraHeaders);
    bodyToSend = file;
  }

  const { status, responseText } = await sendSingleXhrUpload({
    url: apiUrl('/api/attachments/upload'),
    headers,
    body: bodyToSend,
    signal: params.signal,
    onUploadBytesProgress: (loaded, total) => {
      const ratio = loaded / Math.max(1, total);
      const pct = Math.min(82, Math.max(12, Math.round(12 + ratio * 70)));
      params.onProgress?.(pct, 'Uploading');
    },
    onUploadBytesComplete: () => {
      params.onProgress?.(86, 'Uploaded');
      params.onProgress?.(92, 'Processing document');
    },
  });

  let parsed: {
    attachment?: MessageAttachmentSummary;
    error?: { code?: string; message?: string; retryable?: boolean };
  } = {};

  try {
    parsed = JSON.parse(responseText || '{}');
  } catch {
    throw classifyHttpErrorResponse(status);
  }

  if (status >= 200 && status < 300 && parsed.attachment) {
    uploadedAttachmentCache.set(cacheKey, parsed.attachment);
    params.onProgress?.(100, 'Ready to send');
    return parsed.attachment;
  }

  throw classifyHttpErrorResponse(status, parsed.error);
}

export async function deleteServerAttachment(attachmentId: string): Promise<void> {
  for (const [key, val] of uploadedAttachmentCache.entries()) {
    if (val.attachmentId === attachmentId) {
      uploadedAttachmentCache.delete(key);
    }
  }
  try {
    const headers = await getAuthHeaders();
    await fetch(apiUrl(`/api/attachments/${encodeURIComponent(attachmentId)}`), {
      method: 'DELETE',
      headers,
    });
  } catch {
    // Ignore cleanup network errors
  }
}

export async function cleanupServerAttachments(conversationId?: string): Promise<void> {
  try {
    const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
    await fetch(apiUrl('/api/attachments/cleanup'), {
      method: 'POST',
      headers,
      body: JSON.stringify({ conversationId }),
    });
  } catch {
    // Ignore cleanup network errors
  }
}

export interface TranscribeAudioResponse {
  text: string;
  detectedLanguage?: string | null;
}

export async function transcribeAudioRecording(params: {
  audioBase64: string;
  mimeType: string;
}): Promise<TranscribeAudioResponse> {
  let forceTokenRefresh = false;

  for (let attempt = 0; attempt <= 1; attempt++) {
    const headers = await getAuthHeaders(
      { 'Content-Type': 'application/json' },
      forceTokenRefresh
    );
    const response = await fetch(apiUrl('/api/transcribe'), {
      method: 'POST',
      headers,
      body: JSON.stringify({
        audioBase64: params.audioBase64,
        mimeType: params.mimeType,
      }),
    });

    if (response.status === 401 && attempt === 0 && auth.currentUser) {
      forceTokenRefresh = true;
      continue;
    }

    const data = (await response.json().catch(() => ({}))) as {
      text?: string;
      detectedLanguage?: string | null;
      error?: { code?: string; message?: string; retryable?: boolean };
    };

    if (!response.ok) {
      throw classifyHttpErrorResponse(response.status, data?.error);
    }

    return {
      text: (data.text || '').trim(),
      detectedLanguage:
        typeof data.detectedLanguage === 'string' && data.detectedLanguage.trim()
          ? data.detectedLanguage.trim()
          : null,
    };
  }

  throw new AIServiceError(
    'UNAUTHORIZED',
    'Your session has expired. Please sign in again.',
    false
  );
}

export interface SynthesizeSpeechApiParams {
  text: string;
  voiceName: 'Kore' | 'Puck' | 'Charon' | 'Fenrir' | 'Zephyr';
  stylePrompt?: string;
  language?: string;
  signal?: AbortSignal;
}

export interface SynthesizeSpeechApiResult {
  audioBase64: string;
  mimeType: string;
  voiceName: 'Kore' | 'Puck' | 'Charon' | 'Fenrir' | 'Zephyr';
  model?: string;
}

export async function synthesizeSpeechAudio(
  params: SynthesizeSpeechApiParams
): Promise<SynthesizeSpeechApiResult> {
  let forceTokenRefresh = false;

  for (let attempt = 0; attempt <= 1; attempt++) {
    const headers = await getAuthHeaders(
      { 'Content-Type': 'application/json' },
      forceTokenRefresh
    );
    const response = await fetch(apiUrl('/api/tts'), {
      method: 'POST',
      headers,
      body: JSON.stringify({
        text: params.text,
        voiceName: params.voiceName,
        stylePrompt: params.stylePrompt,
        language: params.language,
      }),
      signal: params.signal,
    });

    if (response.status === 401 && attempt === 0 && auth.currentUser) {
      forceTokenRefresh = true;
      continue;
    }

    const data = (await response.json().catch(() => ({}))) as {
      audioBase64?: string;
      mimeType?: string;
      voiceName?: 'Kore' | 'Puck' | 'Charon' | 'Fenrir' | 'Zephyr';
      model?: string;
      error?: { code?: string; message?: string; retryable?: boolean };
    };

    if (!response.ok || !data?.audioBase64) {
      throw classifyHttpErrorResponse(response.status, data?.error);
    }

    return {
      audioBase64: data.audioBase64,
      mimeType: typeof data.mimeType === 'string' ? data.mimeType : 'audio/wav',
      voiceName: data.voiceName || params.voiceName,
      model: data.model,
    };
  }

  throw new AIServiceError(
    'UNAUTHORIZED',
    'Your session has expired. Please sign in again.',
    false
  );
}


export async function requestConversationTitle(firstUserMessage: string): Promise<string | null> {
  try {
    const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
    const response = await fetch(apiUrl('/api/title'), {
      method: 'POST',
      headers,
      body: JSON.stringify({ message: firstUserMessage }),
    });
    if (!response.ok) return null;
    const data = (await response.json()) as { title?: unknown };
    return typeof data.title === 'string' && data.title.trim() ? data.title.trim() : null;
  } catch {
    return null;
  }
}

export async function verifyServerSession(forceTokenRefresh = false): Promise<{
  uid: string;
  email: string;
  emailVerified: boolean;
  phoneNumber: string;
  signInProvider: string;
  role: 'ADMIN' | 'USER';
  isAdmin: boolean;
} | null> {
  try {
    const headers = await getAuthHeaders({}, forceTokenRefresh);
    const response = await fetch(apiUrl('/api/auth/me'), {
      method: 'GET',
      headers,
    });
    if (!response.ok) return null;
    const data = (await response.json()) as {
      uid: string;
      email: string;
      emailVerified: boolean;
      phoneNumber: string;
      signInProvider?: string;
      role?: string;
      isAdmin?: boolean;
    };
    const isAdmin = data.role === 'ADMIN' && data.isAdmin === true;
    return {
      uid: data.uid,
      email: data.email || '',
      emailVerified: Boolean(data.emailVerified),
      phoneNumber: data.phoneNumber || '',
      signInProvider: data.signInProvider || 'unknown',
      role: isAdmin ? 'ADMIN' : 'USER',
      isAdmin,
    };
  } catch {
    return null;
  }
}

export async function verifyAdminAccessOnServer(): Promise<boolean> {
  try {
    const headers = await getAuthHeaders();
    const response = await fetch(apiUrl('/api/admin/verify'), {
      method: 'GET',
      headers,
    });
    if (!response.ok) return false;
    const data = (await response.json().catch(() => ({}))) as {
      authorized?: boolean;
      role?: string;
    };
    return data.authorized === true && data.role === 'ADMIN';
  } catch {
    return false;
  }
}

export async function fetchAdminServerMetrics(): Promise<AdminServerMetrics> {
  const headers = await getAuthHeaders();
  const response = await fetch(apiUrl('/api/admin/metrics'), {
    method: 'GET',
    headers,
  });
  if (!response.ok) {
    const data = (await response.json().catch(() => ({}))) as {
      error?: { message?: string };
    };
    throw new Error(data?.error?.message || 'Unable to load server metrics.');
  }
  return (await response.json()) as AdminServerMetrics;
}

export async function updateAdminServerConfig(
  patch: Partial<AdminQuotaConfig> & { resetToDefaults?: boolean }
): Promise<{ config: AdminQuotaConfig; quota: QuotaLiveSnapshot }> {
  const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
  const response = await fetch(apiUrl('/api/admin/config'), {
    method: 'POST',
    headers,
    body: JSON.stringify(patch),
  });
  if (!response.ok) {
    const data = (await response.json().catch(() => ({}))) as {
      error?: { message?: string };
    };
    throw new Error(data?.error?.message || 'Unable to update server configuration.');
  }
  return (await response.json()) as {
    config: AdminQuotaConfig;
    quota: QuotaLiveSnapshot;
  };
}

export async function probeAdminProjectQuota(): Promise<{
  config: AdminQuotaConfig;
  quota: QuotaLiveSnapshot;
}> {
  const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
  const response = await fetch(apiUrl('/api/admin/quota-probe'), {
    method: 'POST',
    headers,
    body: JSON.stringify({}),
  });
  if (!response.ok) {
    const data = (await response.json().catch(() => ({}))) as {
      error?: { message?: string };
    };
    throw new Error(data?.error?.message || 'Unable to verify Gemini API project quotas.');
  }
  return (await response.json()) as {
    config: AdminQuotaConfig;
    quota: QuotaLiveSnapshot;
  };
}

export async function acknowledgeAdminAlert(params: {
  alertId?: string;
  clearAcknowledged?: boolean;
}): Promise<{ quota: QuotaLiveSnapshot }> {
  const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
  const response = await fetch(apiUrl('/api/admin/alerts/ack'), {
    method: 'POST',
    headers,
    body: JSON.stringify(params),
  });
  if (!response.ok) {
    const data = (await response.json().catch(() => ({}))) as {
      error?: { message?: string };
    };
    throw new Error(data?.error?.message || 'Unable to update alert status.');
  }
  return (await response.json()) as { quota: QuotaLiveSnapshot };
}

export async function fetchAdminUsageReports(): Promise<{
  generatedAt: string;
  model: string;
  dailyReports: QuotaLiveSnapshot['dailyReports'];
  monthlyReports: QuotaLiveSnapshot['monthlyReports'];
}> {
  const headers = await getAuthHeaders();
  const response = await fetch(apiUrl('/api/admin/reports'), {
    method: 'GET',
    headers,
  });
  if (!response.ok) {
    const data = (await response.json().catch(() => ({}))) as {
      error?: { message?: string };
    };
    throw new Error(data?.error?.message || 'Unable to export usage reports.');
  }
  return (await response.json()) as {
    generatedAt: string;
    model: string;
    dailyReports: QuotaLiveSnapshot['dailyReports'];
    monthlyReports: QuotaLiveSnapshot['monthlyReports'];
  };
}

// =========================================================================
// Persistent Cross-Chat Personal Memory REST Client Helpers
// =========================================================================

export async function fetchUserMemoriesApi(fresh = false): Promise<{
  memories: UserMemory[];
  memoryEnabled: boolean;
}> {
  const headers = await getAuthHeaders();
  const response = await fetch(apiUrl(fresh ? '/api/memories?fresh=1' : '/api/memories'), {
    method: 'GET',
    headers,
  });
  if (!response.ok) {
    const data = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
    throw new Error(data?.error?.message || 'Unable to load personal memories.');
  }
  return (await response.json()) as { memories: UserMemory[]; memoryEnabled: boolean };
}

export async function saveUserMemoryApi(payload: {
  category: MemoryCategory;
  memoryKey?: string;
  memoryContent: string;
  importance?: number;
  sourceConversationId?: string;
}): Promise<{
  action: 'created' | 'updated' | 'unchanged';
  memory: UserMemory;
  previousContent?: string;
}> {
  const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
  const response = await fetch(apiUrl('/api/memories'), {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const data = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
    throw new Error(data?.error?.message || 'Unable to save personal memory.');
  }
  return (await response.json()) as {
    action: 'created' | 'updated' | 'unchanged';
    memory: UserMemory;
    previousContent?: string;
  };
}

export async function updateUserMemoryApi(
  memoryId: string,
  patch: {
    category?: MemoryCategory;
    memoryContent?: string;
    importance?: number;
  }
): Promise<{ memory: UserMemory }> {
  const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
  const response = await fetch(apiUrl(`/api/memories/${encodeURIComponent(memoryId)}`), {
    method: 'PATCH',
    headers,
    body: JSON.stringify(patch),
  });
  if (!response.ok) {
    const data = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
    throw new Error(data?.error?.message || 'Unable to update personal memory.');
  }
  return (await response.json()) as { memory: UserMemory };
}

export async function deleteUserMemoryApi(memoryId: string): Promise<void> {
  const headers = await getAuthHeaders();
  const response = await fetch(apiUrl(`/api/memories/${encodeURIComponent(memoryId)}`), {
    method: 'DELETE',
    headers,
  });
  if (!response.ok) {
    const data = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
    throw new Error(data?.error?.message || 'Unable to delete personal memory.');
  }
}

export async function clearAllUserMemoriesApi(): Promise<{ deletedCount: number }> {
  const headers = await getAuthHeaders();
  const response = await fetch(apiUrl('/api/memories'), {
    method: 'DELETE',
    headers,
  });
  if (!response.ok) {
    const data = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
    throw new Error(data?.error?.message || 'Unable to clear personal memories.');
  }
  return (await response.json()) as { deletedCount: number };
}

export async function setMemoryEnabledApi(enabled: boolean): Promise<{ memoryEnabled: boolean }> {
  const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
  const response = await fetch(apiUrl('/api/memories/settings'), {
    method: 'POST',
    headers,
    body: JSON.stringify({ memoryEnabled: enabled }),
  });
  if (!response.ok) {
    const data = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
    throw new Error(data?.error?.message || 'Unable to update memory preference.');
  }
  return (await response.json()) as { memoryEnabled: boolean };
}

// =========================================================================
// Google Maps Platform Client API Helpers (Part L)
// =========================================================================

let cachedClientMapsConfig: { configured: boolean; mapsJsApiKey: string } | null = null;

function notifyIfMapsQuotaError(code?: string, message?: string): void {
  if (code === 'GMP_QUOTA_EXCEEDED' && typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('gmp-quota-exceeded', {
        detail: { reason: message || 'Google Maps API quota exceeded' },
      })
    );
  }
}

export async function fetchMapsClientConfigApi(): Promise<{
  configured: boolean;
  mapsJsApiKey: string;
}> {
  const envKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY?.trim();
  if (envKey && envKey !== 'MY_GOOGLE_MAPS_API_KEY') {
    return { configured: true, mapsJsApiKey: envKey };
  }
  if (cachedClientMapsConfig) {
    return cachedClientMapsConfig;
  }
  try {
    const headers = await getAuthHeaders();
    const response = await fetch(apiUrl('/api/maps/client-config'), {
      method: 'GET',
      headers,
    });
    if (!response.ok) {
      return { configured: false, mapsJsApiKey: '' };
    }
    const data = (await response.json()) as { configured?: boolean; mapsJsApiKey?: string };
    cachedClientMapsConfig = {
      configured: Boolean(data.configured && data.mapsJsApiKey),
      mapsJsApiKey: data.mapsJsApiKey || '',
    };
    return cachedClientMapsConfig;
  } catch {
    return { configured: false, mapsJsApiKey: '' };
  }
}

export async function computeRouteApi(params: {
  origin: string | MapStopPoint;
  destination: string | MapStopPoint;
  waypoints?: Array<string | MapStopPoint>;
  travelMode: MapTravelMode;
  alternatives?: boolean;
  optimizeWaypoints?: boolean;
  userLocation?: UserLocationPoint;
  signal?: AbortSignal;
}): Promise<MapDataPayload> {
  const { signal, ...bodyParams } = params;
  const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
  const response = await fetch(apiUrl('/api/maps/routes/compute'), {
    method: 'POST',
    headers,
    body: JSON.stringify(bodyParams),
    signal,
  });
  const data = (await response.json().catch(() => ({}))) as {
    mapData?: MapDataPayload;
    error?: { code?: string; message?: string };
  };
  if (!response.ok || !data.mapData) {
    notifyIfMapsQuotaError(data?.error?.code, data?.error?.message);
    throw new AIServiceError(
      data?.error?.code || 'GMP_UPSTREAM',
      data?.error?.message || 'Unable to compute route.',
      false
    );
  }
  return data.mapData;
}

