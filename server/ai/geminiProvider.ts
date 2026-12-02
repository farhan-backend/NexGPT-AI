import { GoogleGenAI, Type } from '@google/genai';
import {
  loadStoredAttachment,
  selectRelevantDocumentChunks,
} from '../multimodal/processor.ts';
import {
  estimateTextTokens,
  optimizeConversationContext,
} from './contextManager.ts';
import { buildPerTurnLanguageInstruction } from './languageDetector.ts';
import {
  NEXGPT_AI_MODEL,
  getVerifiedModelCapabilities,
  updateVerifiedModelCapabilities,
} from './modelConfig.ts';
import { quotaManager } from './quotaManager.ts';
import {
  CONTINUE_GENERATION_PROMPT,
  NEXGPT_SYSTEM_INSTRUCTION,
  TITLE_SYSTEM_INSTRUCTION,
} from './systemPrompt.ts';
import { AIProviderError } from './types.ts';
import type {
  AIProvider,
  ChatMessagePayload,
  GeminiPrebuiltVoiceName,
  StreamChatOptions,
  SynthesizeSpeechOptions,
  SynthesizeSpeechResult,
  TranscribeAudioOptions,
  TranscribeAudioResult,
} from './types.ts';

const MAX_RETRY_ATTEMPTS = 3; // Initial attempt + up to 3 retries with exponential backoff & Retry-After

import type { ExtraGeminiPart } from './types.ts';

type GeminiPart =
  | { text: string }
  | { inlineData: { mimeType: string; data: string } }
  | { fileData: { fileUri: string; mimeType?: string } };

interface GeminiContent {
  role: 'user' | 'model';
  parts: GeminiPart[];
}

function getApiKey(): string | undefined {
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key || key === 'MY_GEMINI_API_KEY') {
    return undefined;
  }
  return key;
}

function createClient(): GoogleGenAI {
  const apiKey = getApiKey();
  if (!apiKey) {
    throw new AIProviderError(
      'INVALID_CONFIG',
      'The AI service is not configured yet. Please ensure GEMINI_API_KEY is set in Settings > Secrets.',
      503,
      { retryable: false, errorSource: 'gemini' }
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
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

function extractRetryAfterSecFromError(error: unknown, rawMessage: string): number | undefined {
  // Check structured HTTP headers if exposed on SDK error object
  if (typeof error === 'object' && error !== null) {
    const errObj = error as {
      headers?: Record<string, string> | { get?: (k: string) => string | null };
      response?: { headers?: Record<string, string> | { get?: (k: string) => string | null } };
    };
    const headers = errObj.headers || errObj.response?.headers;
    if (headers) {
      const rawHeader =
        typeof (headers as { get?: (k: string) => string | null }).get === 'function'
          ? (headers as { get: (k: string) => string | null }).get('retry-after')
          : (headers as Record<string, string>)['retry-after'] ||
            (headers as Record<string, string>)['Retry-After'];
      if (rawHeader) {
        const numeric = Number.parseFloat(rawHeader);
        if (Number.isFinite(numeric) && numeric > 0) {
          return Math.ceil(numeric);
        }
        const dateMs = Date.parse(rawHeader);
        if (Number.isFinite(dateMs)) {
          const deltaSec = Math.ceil((dateMs - Date.now()) / 1000);
          if (deltaSec > 0) return deltaSec;
        }
      }
    }
  }

  // Fallback to parsing Retry-After / retryDelay embedded in Gemini error messages
  const lower = rawMessage.toLowerCase();
  const retryMatch = lower.match(
    /(?:retry\s+(?:in|after)\s+|retrydelay["']?\s*[:=]\s*["']?)(\d+(?:\.\d+)?)\s*s/
  );
  if (retryMatch) {
    const parsed = Number.parseFloat(retryMatch[1]);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.ceil(parsed);
    }
  }

  return undefined;
}

function buildMultimodalPartsForMessage(params: {
  msg: ChatMessagePayload;
  userId?: string;
  isLatestTurn: boolean;
  allowHistoricalInlineBinary: boolean;
  latestUserQuery: string;
}): GeminiPart[] {
  const { msg, userId, isLatestTurn, allowHistoricalInlineBinary, latestUserQuery } = params;
  const parts: GeminiPart[] = [];
  const userText = msg.content.trim();
  const queryForChunks = latestUserQuery || userText;

  if (userId && Array.isArray(msg.attachmentIds) && msg.attachmentIds.length > 0) {
    for (const attId of msg.attachmentIds) {
      const record = loadStoredAttachment(userId, attId);
      if (!record) {
        parts.push({
          text: `[Note: A previously attached file (ID: ${attId}) is no longer in temporary server cache. If the user asks about specific details not already discussed in this conversation, ask them to re-attach the file.]`,
        });
        continue;
      }

      const includeBinary = isLatestTurn || allowHistoricalInlineBinary;

      if (record.category === 'image') {
        if (includeBinary && record.inlineMimeType && record.inlineBase64) {
          parts.push({
            inlineData: {
              mimeType: record.inlineMimeType,
              data: record.inlineBase64,
            },
          });
        }
        parts.push({
          text: `[Attached Image: "${record.fileName}" (${record.summaryPreview})]`,
        });
      } else if (record.category === 'video') {
        if (includeBinary && record.inlineMimeType && record.inlineBase64) {
          parts.push({
            inlineData: {
              mimeType: record.inlineMimeType,
              data: record.inlineBase64,
            },
          });
          parts.push({
            text: `[Attached Video: "${record.fileName}" (${record.summaryPreview}). ${record.analysisMethodNote || ''}]`,
          });
        } else if (
          includeBinary &&
          record.extractedFrames &&
          record.extractedFrames.length > 0
        ) {
          parts.push({
            text: `[Attached Video: "${record.fileName}" (${record.summaryPreview}) — Note: Full video binary exceeded direct inline limit; below are ${record.extractedFrames.length} representative frames sampled across the video duration. State clearly that your analysis is based on these extracted frames.]`,
          });
          for (const frame of record.extractedFrames) {
            parts.push({
              inlineData: {
                mimeType: frame.mimeType,
                data: frame.base64Data,
              },
            });
            parts.push({
              text: `[Video Frame at ${frame.timestampSec.toFixed(1)}s]`,
            });
          }
        } else {
          parts.push({
            text: `[Previously Attached Video: "${record.fileName}" (${record.summaryPreview})]`,
          });
        }
      } else if (record.category === 'document') {
        const hasExtractedText = Boolean(
          (record.textChunks && record.textChunks.length > 0) || record.extractedText
        );

        if (
          record.inlineMimeType === 'application/pdf' &&
          record.inlineBase64 &&
          (isLatestTurn || (!hasExtractedText && allowHistoricalInlineBinary))
        ) {
          parts.push({
            inlineData: {
              mimeType: 'application/pdf',
              data: record.inlineBase64,
            },
          });
        } else if (
          Array.isArray(record.scannedPageImages) &&
          record.scannedPageImages.length > 0 &&
          (isLatestTurn || allowHistoricalInlineBinary)
        ) {
          parts.push({
            text: `[Attached Scanned PDF Document: "${record.fileName}" (${record.summaryPreview}) — Below are ${record.scannedPageImages.length} page-ordered high-resolution scans extracted from the PDF. Perform visual OCR and layout inspection across these pages while preserving page references.]`,
          });
          for (const scanPage of record.scannedPageImages) {
            parts.push({
              inlineData: {
                mimeType: scanPage.mimeType || 'image/jpeg',
                data: scanPage.base64Data,
              },
            });
            parts.push({
              text: `[Scanned PDF Page ${scanPage.pageNumber} of ${record.pageCount || record.scannedPageImages.length} — "${record.fileName}"]`,
            });
          }
        }

        const relevantText =
          record.textChunks && record.textChunks.length > 0
            ? selectRelevantDocumentChunks(
                record.textChunks,
                queryForChunks || record.fileName,
                isLatestTurn ? 32000 : 16000
              )
            : record.extractedText || '';

        if (relevantText) {
          parts.push({
            text: `=== ATTACHED DOCUMENT: "${record.fileName}" (${record.summaryPreview}) ===\n${relevantText}\n=== END OF DOCUMENT "${record.fileName}" ===`,
          });
        } else if (record.isScannedOrVisualPdf) {
          parts.push({
            text: `[Attached Scanned/Visual PDF Document: "${record.fileName}" (${record.summaryPreview}) — Analyze the PDF pages directly using visual OCR and layout inspection, citing page numbers where applicable.]`,
          });
        } else {
          parts.push({
            text: `[Attached Document: "${record.fileName}" (${record.summaryPreview})]`,
          });
        }
      }
    }
  }

  if (userText) {
    parts.push({ text: userText });
  } else if (parts.length > 0) {
    parts.push({
      text: 'Please analyze the attached file(s) and provide a clear, helpful explanation.',
    });
  }

  return parts;
}

function buildGeminiContents(
  messages: ChatMessagePayload[],
  mode: 'default' | 'continue',
  userId?: string,
  extraUserParts?: ExtraGeminiPart[]
): GeminiContent[] {
  const normalized: GeminiContent[] = [];

  let latestUserQuery = '';
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user' && messages[i].content.trim()) {
      latestUserQuery = messages[i].content.trim();
      break;
    }
  }

  // Allow up to 3 recent historical messages with visual attachments to keep inline binary context
  let visualHistoryAllowance = 3;
  const allowBinaryAtIndex = new Set<number>();
  for (let i = messages.length - 1; i >= 0; i--) {
    if (Array.isArray(messages[i].attachmentIds) && messages[i].attachmentIds!.length > 0) {
      if (visualHistoryAllowance > 0) {
        allowBinaryAtIndex.add(i);
        visualHistoryAllowance--;
      }
    }
  }

  for (let idx = 0; idx < messages.length; idx++) {
    const msg = messages[idx];
    const isLatestTurn = idx === messages.length - 1;
    const parts = buildMultimodalPartsForMessage({
      msg,
      userId,
      isLatestTurn,
      allowHistoricalInlineBinary: allowBinaryAtIndex.has(idx),
      latestUserQuery,
    });
    if (parts.length === 0) continue;

    const role: 'user' | 'model' = msg.role === 'assistant' ? 'model' : 'user';
    const previous = normalized[normalized.length - 1];
    if (previous && previous.role === role) {
      previous.parts.push(...parts);
    } else {
      normalized.push({ role, parts });
    }
  }

  while (normalized.length > 0 && normalized[0].role !== 'user') {
    normalized.shift();
  }

  if (mode === 'continue') {
    const last = normalized[normalized.length - 1];
    if (last && last.role === 'model') {
      normalized.push({
        role: 'user',
        parts: [{ text: CONTINUE_GENERATION_PROMPT }],
      });
    }
  } else {
    const last = normalized[normalized.length - 1];
    if (last && last.role === 'model') {
      normalized.push({
        role: 'user',
        parts: [{ text: 'Please continue.' }],
      });
    }
  }

  if (Array.isArray(extraUserParts) && extraUserParts.length > 0 && normalized.length > 0) {
    const lastUserEntry = [...normalized].reverse().find((c) => c.role === 'user');
    if (lastUserEntry) {
      // Prepend media/link parts before final user text so multimodal context comes naturally first
      lastUserEntry.parts = [...extraUserParts, ...lastUserEntry.parts];
    }
  }

  return normalized;
}

export function mapGeminiError(error: unknown): AIProviderError {
  if (error instanceof AIProviderError) {
    return error;
  }

  const rawMessage = error instanceof Error ? error.message : String(error ?? '');
  const lower = rawMessage.toLowerCase();
  const status =
    typeof error === 'object' && error !== null && 'status' in error
      ? Number((error as { status?: unknown }).status)
      : typeof error === 'object' && error !== null && 'statusCode' in error
      ? Number((error as { statusCode?: unknown }).statusCode)
      : undefined;

  const retryAfterSec = extractRetryAfterSecFromError(error, rawMessage);

  // HTTP 400 — Invalid request / bad argument
  if (
    status === 400 &&
    !lower.includes('api_key_invalid') &&
    !lower.includes('api key not valid')
  ) {
    return new AIProviderError(
      'VALIDATION',
      'The AI request could not be processed due to invalid input parameters. Please try rephrasing or starting a new chat.',
      400,
      { retryable: false, errorSource: 'gemini' }
    );
  }

  // HTTP 401 — Invalid or missing API key
  if (
    status === 401 ||
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid') ||
    lower.includes('invalid api key') ||
    lower.includes('unauthenticated')
  ) {
    return new AIProviderError(
      'INVALID_CONFIG',
      'AI authentication failed. Please check the configured Gemini API key in Settings > Secrets.',
      401,
      { retryable: false, errorSource: 'gemini' }
    );
  }

  // HTTP 403 — Permission or quota/billing restriction
  if (status === 403 || lower.includes('permission_denied')) {
    if (lower.includes('quota') || lower.includes('billing')) {
      quotaManager.recordUpstreamQuotaExhausted(rawMessage);
      return new AIProviderError(
        'QUOTA_EXCEEDED',
        `The Gemini API project has reached its configured quota or billing limit for ${NEXGPT_AI_MODEL}. Please check your Gemini API project quota in Settings > Secrets.`,
        403,
        { retryable: false, errorSource: 'gemini' }
      );
    }
    return new AIProviderError(
      'FORBIDDEN',
      `Access to ${NEXGPT_AI_MODEL} was denied by the Gemini API project. Please verify your API key permissions in Settings > Secrets.`,
      403,
      { retryable: false, errorSource: 'gemini' }
    );
  }

  // HTTP 404 — Model unavailable on configured project (NEVER silently switch models)
  if (status === 404 || lower.includes('not_found') || lower.includes('model not found')) {
    return new AIProviderError(
      'MODEL_UNAVAILABLE',
      `The configured model (${NEXGPT_AI_MODEL}) was not found or is currently unavailable on this Gemini API project. Model switching is disabled.`,
      404,
      { retryable: false, errorSource: 'gemini' }
    );
  }

  // HTTP 413 — Payload too large
  if (
    status === 413 ||
    lower.includes('payload too large') ||
    lower.includes('request payload size exceeds') ||
    lower.includes('token_limit_exceeded') ||
    lower.includes('exceeds the maximum number of tokens')
  ) {
    return new AIProviderError(
      'PAYLOAD_TOO_LARGE',
      'This conversation or attached file exceeds the single-request token limit. Please try a smaller attachment or start a new conversation.',
      413,
      { retryable: false, errorSource: 'gemini' }
    );
  }

  // HTTP 429 — Rate limit or quota exceeded
  if (
    status === 429 ||
    lower.includes('resource_exhausted') ||
    lower.includes('rate limit') ||
    lower.includes('too many requests') ||
    lower.includes('quota')
  ) {
    const isDailyQuota =
      lower.includes('per day') ||
      lower.includes('daily') ||
      lower.includes('quota exceeded for quota metric');

    if (isDailyQuota) {
      quotaManager.recordUpstreamQuotaExhausted(rawMessage);
      return new AIProviderError(
        'QUOTA_EXCEEDED',
        `The Gemini API project has reached its daily quota for ${NEXGPT_AI_MODEL}. Please wait for the quota window to reset or review project quotas in the Admin Console.`,
        429,
        { retryable: false, retryAfterSec: retryAfterSec ?? 60, errorSource: 'gemini' }
      );
    }

    quotaManager.recordUpstreamRateLimit(retryAfterSec);
    return new AIProviderError(
      'RATE_LIMIT',
      retryAfterSec
        ? `The Gemini API (${NEXGPT_AI_MODEL}) is temporarily busy. Please retry in ${retryAfterSec} seconds.`
        : `The Gemini API (${NEXGPT_AI_MODEL}) is temporarily rate-limited. Please wait a few seconds and click Retry.`,
      429,
      { retryable: true, retryAfterSec: retryAfterSec ?? 4, errorSource: 'gemini' }
    );
  }

  // HTTP 408 / 504 — Timeout
  if (
    status === 408 ||
    status === 504 ||
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('deadline_exceeded')
  ) {
    return new AIProviderError(
      'TIMEOUT',
      'The AI service timed out while processing your request. Please click Retry.',
      504,
      { retryable: true, errorSource: 'gemini' }
    );
  }

  // HTTP 503 — Service unavailable / overloaded
  if (
    status === 503 ||
    lower.includes('overloaded') ||
    lower.includes('service unavailable') ||
    lower.includes('temporarily unavailable')
  ) {
    return new AIProviderError(
      'UNAVAILABLE',
      `The AI model (${NEXGPT_AI_MODEL}) is temporarily busy. Please wait a moment and click Retry.`,
      503,
      { retryable: true, retryAfterSec: retryAfterSec ?? 3, errorSource: 'gemini' }
    );
  }

  // HTTP 500 — Internal error
  if (status === 500 || lower.includes('internal error')) {
    return new AIProviderError(
      'INTERNAL_ERROR',
      'The upstream AI service encountered an internal error. Please retry your request.',
      500,
      { retryable: true, errorSource: 'gemini' }
    );
  }

  // HTTP 502 / Network / Upstream error
  return new AIProviderError(
    'UPSTREAM_ERROR',
    'The AI service connection was interrupted. Please click Retry to send your message again.',
    502,
    { retryable: true, errorSource: 'gemini' }
  );
}

export class GeminiAIProvider implements AIProvider {
  public readonly id = 'gemini' as const;
  public readonly displayName = 'Gemini';
  public readonly model = NEXGPT_AI_MODEL;

  public isConfigured(): boolean {
    return Boolean(getApiKey());
  }

  /**
   * Queries the actual Gemini API project for verified model capabilities
   * (`inputTokenLimit`, `outputTokenLimit`, `supportedActions`) for `gemini-3.5-flash-lite`.
   */
  public async probeProjectQuota(): Promise<void> {
    if (!this.isConfigured()) {
      updateVerifiedModelCapabilities({
        verifiedWithApi: false,
        lastVerifiedAt: Date.now(),
        verificationNote: 'GEMINI_API_KEY is not configured yet.',
      });
      return;
    }

    try {
      const ai = createClient();
      const modelInfo = await ai.models.get({ model: NEXGPT_AI_MODEL });
      const current = getVerifiedModelCapabilities();
      updateVerifiedModelCapabilities({
        displayName: modelInfo.displayName || current.displayName,
        version: modelInfo.version || current.version,
        verifiedWithApi: true,
        lastVerifiedAt: Date.now(),
        inputTokenLimit:
          typeof modelInfo.inputTokenLimit === 'number' && modelInfo.inputTokenLimit > 0
            ? modelInfo.inputTokenLimit
            : current.inputTokenLimit,
        outputTokenLimit:
          typeof modelInfo.outputTokenLimit === 'number' && modelInfo.outputTokenLimit > 0
            ? modelInfo.outputTokenLimit
            : current.outputTokenLimit,
        supportedActions:
          Array.isArray(modelInfo.supportedActions) && modelInfo.supportedActions.length > 0
            ? modelInfo.supportedActions
            : current.supportedActions,
        verificationNote: `Verified live against Gemini API project (${modelInfo.name || NEXGPT_AI_MODEL}).`,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      updateVerifiedModelCapabilities({
        verifiedWithApi: false,
        lastVerifiedAt: Date.now(),
        verificationNote: `Live model metadata probe returned: ${msg.slice(0, 140)}`,
      });
    }
  }

  public async *streamChat(options: StreamChatOptions): AsyncGenerator<string, void, unknown> {
    const ai = createClient();
    const mode = options.mode ?? 'default';
    const quotaCfg = quotaManager.getConfig();

    const effectiveMaxInputTokens = options.maxInputTokens ?? quotaCfg.maxInputTokens;
    const effectiveMaxOutputTokens = options.maxOutputTokens ?? quotaCfg.maxOutputTokens;

    // Intelligent generous context budgeting without unnecessary truncation
    const optimized = optimizeConversationContext(options.messages, effectiveMaxInputTokens);
    const contents = buildGeminiContents(
      optimized.messages,
      mode,
      options.userId,
      options.extraUserParts
    );

    if (contents.length === 0) {
      throw new AIProviderError(
        'VALIDATION',
        'Please enter a message or attach a file before sending.',
        400,
        { retryable: false, errorSource: 'backend' }
      );
    }

    // Determine latest user message language so Gemini responds in the exact same language
    const latestUserMessage =
      [...optimized.messages].reverse().find((m) => m.role === 'user' && m.content.trim()) ??
      optimized.messages[optimized.messages.length - 1];
    const { directive: languageDirective } = buildPerTurnLanguageInstruction(
      latestUserMessage?.content || '',
      options.detectedLanguage
    );
    const systemSections = [
      NEXGPT_SYSTEM_INSTRUCTION,
      options.memoryContext?.trim() || '',
      options.extraSystemContext?.trim() || '',
      languageDirective,
    ].filter(Boolean);
    const effectiveSystemInstruction = systemSections.join('\n\n');

    let retryCount = 0;
    let totalOutputText = '';
    let actualInputTokens: number | undefined;
    let actualOutputTokens: number | undefined;

    while (true) {
      let producedTextOnThisAttempt = false;

      try {
        const stream = await ai.models.generateContentStream({
          model: NEXGPT_AI_MODEL,
          contents,
          config: {
            systemInstruction: effectiveSystemInstruction,
            maxOutputTokens: effectiveMaxOutputTokens,
            ...(options.enableUrlContext ? { tools: [{ urlContext: {} }] } : {}),
          },
        });

        for await (const chunk of stream) {
          if (options.signal?.aborted) {
            return;
          }
          if (chunk.usageMetadata) {
            if (typeof chunk.usageMetadata.promptTokenCount === 'number') {
              actualInputTokens = chunk.usageMetadata.promptTokenCount;
            }
            if (typeof chunk.usageMetadata.candidatesTokenCount === 'number') {
              actualOutputTokens = chunk.usageMetadata.candidatesTokenCount;
            }
          }
          const text = chunk.text;
          if (typeof text === 'string' && text.length > 0) {
            producedTextOnThisAttempt = true;
            totalOutputText += text;
            yield text;
          }
        }

        if (!producedTextOnThisAttempt && !options.signal?.aborted) {
          throw new AIProviderError(
            'EMPTY_RESPONSE',
            'The AI model returned an empty response. Please click Retry.',
            502,
            { retryable: true, errorSource: 'gemini' }
          );
        }

        const estimatedOutputTokens = estimateTextTokens(totalOutputText);
        options.onStats?.({
          model: NEXGPT_AI_MODEL,
          estimatedInputTokens: actualInputTokens ?? optimized.estimatedInputTokens,
          estimatedOutputTokens: actualOutputTokens ?? estimatedOutputTokens,
          actualInputTokens,
          actualOutputTokens,
          usageSource:
            actualInputTokens !== undefined || actualOutputTokens !== undefined
              ? 'gemini_metadata'
              : 'estimated',
          retryCount,
          contextSummarized: optimized.wasSummarized,
        });
        return;
      } catch (error) {
        if (options.signal?.aborted) {
          return;
        }

        const mappedError = mapGeminiError(error);

        // STRICT MODEL RESTRICTION: Retry ONLY on NEXGPT_AI_MODEL (`gemini-3.5-flash-lite`)
        // with exponential backoff and Retry-After respect — NEVER switch models.
        const canRetry =
          !producedTextOnThisAttempt &&
          mappedError.retryable &&
          retryCount < MAX_RETRY_ATTEMPTS;

        if (!canRetry) {
          throw mappedError;
        }

        retryCount += 1;
        const baseDelayMs = mappedError.retryAfterSec
          ? Math.min(mappedError.retryAfterSec * 1000, 10_000)
          : 600 * Math.pow(2, retryCount - 1);
        const jitterMs = Math.floor(Math.random() * 350);

        await sleepWithAbort(baseDelayMs + jitterMs, options.signal);
        if (options.signal?.aborted) {
          return;
        }
      }
    }
  }

  public async generateTitle(
    firstUserMessage: string,
    signal?: AbortSignal
  ): Promise<{ title: string; inputTokens: number; outputTokens: number }> {
    const ai = createClient();
    const cleaned = firstUserMessage.trim().slice(0, 600);

    try {
      const response = await ai.models.generateContent({
        model: NEXGPT_AI_MODEL,
        contents: `User message: ${cleaned}`,
        config: {
          systemInstruction: TITLE_SYSTEM_INSTRUCTION,
          maxOutputTokens: 48,
        },
      });

      if (signal?.aborted) {
        return { title: '', inputTokens: 0, outputTokens: 0 };
      }

      const raw = (response.text ?? '')
        .replace(/[\r\n]+/g, ' ')
        .replace(/^["'`#\-\s]+|["'`.\s]+$/g, '')
        .trim();

      const inputTokens =
        response.usageMetadata?.promptTokenCount ?? estimateTextTokens(cleaned);
      const outputTokens =
        response.usageMetadata?.candidatesTokenCount ?? estimateTextTokens(raw);

      if (raw.length >= 2) {
        return { title: raw.slice(0, 72), inputTokens, outputTokens };
      }
      return { title: '', inputTokens, outputTokens };
    } catch {
      return { title: '', inputTokens: 0, outputTokens: 0 };
    }
  }

  public async transcribeAudio(options: TranscribeAudioOptions): Promise<TranscribeAudioResult> {
    const ai = createClient();
    const cleanedBase64 = options.audioBase64.includes(',')
      ? options.audioBase64.split(',')[1]
      : options.audioBase64;

    if (!cleanedBase64 || cleanedBase64.length < 16) {
      throw new AIProviderError('VALIDATION', 'No valid audio data was captured.', 400, {
        retryable: false,
        errorSource: 'attachment',
      });
    }

    const rawMime = (options.mimeType?.split(';')[0]?.trim() || 'audio/webm').toLowerCase();
    const mimeType =
      rawMime === 'video/webm'
        ? 'audio/webm'
        : rawMime === 'video/mp4' ||
          rawMime === 'audio/m4a' ||
          rawMime === 'audio/x-m4a' ||
          rawMime === 'audio/mp4a-latm'
        ? 'audio/mp4'
        : rawMime === 'audio/x-wav' || rawMime === 'audio/wave'
        ? 'audio/wav'
        : rawMime === 'audio/mpeg3' || rawMime === 'audio/x-mpeg-3'
        ? 'audio/mp3'
        : rawMime.startsWith('audio/')
        ? rawMime
        : 'audio/webm';

    const autoMultilingualPrompt = [
      'Listen carefully to the spoken audio and perform automatic multilingual speech recognition.',
      'Rules:',
      '1. Automatically detect the spoken language (for example: English, Hindi, Urdu, Marathi, Arabic, French, Spanish, Chinese, Japanese, Korean, German, Portuguese, or any other language spoken).',
      '2. Transcribe the exact spoken words verbatim in the ORIGINAL spoken language and its natural native script (e.g., Devanagari for Hindi and Marathi, Perso-Arabic script for Urdu and Arabic, Kanji/Kana for Japanese, Chinese characters for Chinese, Latin script for English/French/Spanish).',
      '3. NEVER translate the audio into English or any other language.',
      '4. If the speaker naturally code-switches between two languages, preserve the exact spoken wording cleanly.',
      '5. If there is only silence, noise, or unintelligible sound, return an empty string for transcript.',
      '6. Return a JSON object with keys "transcript" (string) and "detectedLanguage" (standard English language name such as "English", "Hindi", "Marathi", "Urdu", "Arabic", "French", "Spanish", "Chinese", "Japanese").',
    ].join('\n');

    let retryCount = 0;
    while (true) {
      try {
        const response = await ai.models.generateContent({
          model: NEXGPT_AI_MODEL,
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType,
                  data: cleanedBase64,
                },
              },
              {
                text: autoMultilingualPrompt,
              },
            ],
          },
          config: {
            maxOutputTokens: 2048,
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                transcript: {
                  type: Type.STRING,
                  description:
                    'Verbatim transcription in the original spoken language and natural native script without translation.',
                },
                detectedLanguage: {
                  type: Type.STRING,
                  description:
                    'Primary detected spoken language name in English (e.g., English, Hindi, Marathi, Urdu, Arabic, French, Spanish, Chinese, Japanese).',
                },
              },
              required: ['transcript', 'detectedLanguage'],
            },
          },
        });

        const rawText = (response.text ?? '').trim();
        let transcript = '';
        let detectedLanguage: string | undefined;

        if (rawText) {
          try {
            const parsed = JSON.parse(rawText) as {
              transcript?: unknown;
              detectedLanguage?: unknown;
            };
            if (typeof parsed.transcript === 'string') {
              transcript = parsed.transcript.trim();
            }
            if (
              typeof parsed.detectedLanguage === 'string' &&
              parsed.detectedLanguage.trim()
            ) {
              detectedLanguage = parsed.detectedLanguage.trim().slice(0, 48);
            }
          } catch {
            // Safe fallback if the response was plain text instead of JSON
            transcript = rawText.replace(/^["'`]+|["'`]+$/g, '').trim();
          }
        }

        const approxAudioTokens = Math.ceil((cleanedBase64.length * 3) / 4 / 1000);
        return {
          text: transcript,
          detectedLanguage,
          model: NEXGPT_AI_MODEL,
          inputTokens: response.usageMetadata?.promptTokenCount ?? approxAudioTokens,
          outputTokens:
            response.usageMetadata?.candidatesTokenCount ?? estimateTextTokens(transcript),
        };
      } catch (error) {
        const mappedError = mapGeminiError(error);
        if (!mappedError.retryable || retryCount >= 2) {
          throw mappedError;
        }
        retryCount += 1;
        const waitMs = mappedError.retryAfterSec
          ? Math.min(mappedError.retryAfterSec * 1000, 6_000)
          : 500 * Math.pow(2, retryCount - 1);
        await sleepWithAbort(waitMs, options.signal);
        if (options.signal?.aborted) {
          throw new AIProviderError('TIMEOUT', 'Transcription cancelled.', 499, {
            retryable: false,
            errorSource: 'backend',
          });
        }
      }
    }
  }

  public async synthesizeSpeech(options: SynthesizeSpeechOptions): Promise<SynthesizeSpeechResult> {
    const ai = createClient();
    const cleanedText = (options.text || '').trim().slice(0, 4000);
    if (!cleanedText) {
      throw new AIProviderError('VALIDATION', 'Text is required for speech synthesis.', 400, {
        retryable: false,
        errorSource: 'backend',
      });
    }

    const ttsModel = 'gemini-3.8-flash-tts';
    const voiceName: GeminiPrebuiltVoiceName = options.voiceName || 'Kore';
    const defaultKoreStyleInstruction =
      'Speak in a natural, enthusiastic, bright young-adult female voice. Maintain a clear medium pitch, friendly conversational delivery, natural pauses, smooth pronunciation and expressive intonation. Avoid robotic delivery, excessive excitement or unnatural pacing.';

    const effectiveStylePrompt =
      options.stylePrompt && options.stylePrompt.trim()
        ? options.stylePrompt.trim().slice(0, 450)
        : defaultKoreStyleInstruction;

    const part: Record<string, unknown> = {
      text: cleanedText,
      speechMetadata: {
        style: effectiveStylePrompt,
      },
    };

    let retryCount = 0;
    while (true) {
      try {
        const response = await ai.models.generateContent({
          model: ttsModel,
          contents: [
            {
              role: 'user',
              parts: [part],
            },
          ],
          config: {
            responseModalities: ['AUDIO'],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: {
                  voiceName,
                },
              },
            },
          },
        });

        let inlineData = response.candidates?.[0]?.content?.parts?.[0]?.inlineData;
        if (!inlineData?.data && response.candidates?.[0]?.content?.parts) {
          for (const candidatePart of response.candidates[0].content.parts) {
            if (candidatePart?.inlineData?.data) {
              inlineData = candidatePart.inlineData;
              break;
            }
          }
        }

        const audioBase64 = inlineData?.data;

        if (!audioBase64) {
          throw new AIProviderError(
            'EMPTY_RESPONSE',
            'Gemini TTS did not return an audio stream.',
            502,
            { retryable: true, errorSource: 'gemini' }
          );
        }

        const estimatedIn =
          response.usageMetadata?.promptTokenCount ?? estimateTextTokens(cleanedText);
        const estimatedOut =
          response.usageMetadata?.candidatesTokenCount ??
          Math.max(120, Math.ceil(cleanedText.length / 3));

        return {
          audioBase64,
          mimeType: inlineData?.mimeType || 'audio/wav',
          voiceName,
          model: ttsModel,
          inputTokens: estimatedIn,
          outputTokens: estimatedOut,
        };
      } catch (error) {
        const mappedError = mapGeminiError(error);
        if (!mappedError.retryable || retryCount >= 2) {
          throw mappedError;
        }
        retryCount += 1;
        const waitMs = mappedError.retryAfterSec
          ? Math.min(mappedError.retryAfterSec * 1000, 5_000)
          : 450 * Math.pow(2, retryCount - 1);
        await sleepWithAbort(waitMs, options.signal);
        if (options.signal?.aborted) {
          throw new AIProviderError('TIMEOUT', 'Speech generation cancelled.', 499, {
            retryable: false,
            errorSource: 'backend',
          });
        }
      }
    }
  }
}

