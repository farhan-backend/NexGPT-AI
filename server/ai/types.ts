export type ChatRole = 'user' | 'assistant';

export interface ChatMessagePayload {
  role: ChatRole;
  content: string;
  attachmentIds?: string[];
}

export type GenerationMode = 'default' | 'continue';

export interface StreamCompletionStats {
  model: string;
  estimatedInputTokens: number;
  estimatedOutputTokens: number;
  actualInputTokens?: number;
  actualOutputTokens?: number;
  usageSource?: 'gemini_metadata' | 'estimated';
  retryCount: number;
  queuedWaitMs?: number;
  contextSummarized: boolean;
}

export type ExtraGeminiPart =
  | { text: string }
  | { inlineData: { mimeType: string; data: string } }
  | { fileData: { fileUri: string; mimeType?: string } };

export interface StreamChatOptions {
  messages: ChatMessagePayload[];
  mode?: GenerationMode;
  userId?: string;
  detectedLanguage?: string;
  memoryContext?: string;
  extraSystemContext?: string;
  extraUserParts?: ExtraGeminiPart[];
  enableUrlContext?: boolean;
  maxInputTokens?: number;
  maxOutputTokens?: number;
  signal?: AbortSignal;
  onStats?: (stats: StreamCompletionStats) => void;
}

export interface TranscribeAudioOptions {
  audioBase64: string;
  mimeType: string;
  language?: string;
  signal?: AbortSignal;
}

export interface TranscribeAudioResult {
  text: string;
  detectedLanguage?: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
}

export type AIErrorCode =
  | 'VALIDATION'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'QUOTA_EXCEEDED'
  | 'SPENDING_CEILING_REACHED'
  | 'MODEL_UNAVAILABLE'
  | 'TIMEOUT'
  | 'PAYLOAD_TOO_LARGE'
  | 'RATE_LIMIT'
  | 'DUPLICATE_REQUEST'
  | 'ABUSE_DETECTED'
  | 'INTERNAL_ERROR'
  | 'UPSTREAM_ERROR'
  | 'UNAVAILABLE'
  | 'EMPTY_RESPONSE'
  | 'INVALID_CONFIG'
  | 'UNKNOWN';

export class AIProviderError extends Error {
  public readonly code: AIErrorCode;
  public readonly statusCode: number;
  public readonly retryable: boolean;
  public readonly retryAfterSec?: number;
  public readonly errorSource: 'gemini' | 'backend' | 'attachment';

  constructor(
    code: AIErrorCode,
    message: string,
    statusCode = 500,
    options?: {
      retryable?: boolean;
      retryAfterSec?: number;
      errorSource?: 'gemini' | 'backend' | 'attachment';
    }
  ) {
    super(message);
    this.name = 'AIProviderError';
    this.code = code;
    this.statusCode = statusCode;
    const defaultRetryable =
      code === 'RATE_LIMIT' ||
      code === 'TIMEOUT' ||
      code === 'UNAVAILABLE' ||
      code === 'UPSTREAM_ERROR' ||
      code === 'EMPTY_RESPONSE' ||
      code === 'INTERNAL_ERROR' ||
      statusCode === 408 ||
      statusCode === 429 ||
      statusCode >= 500;
    this.retryable = options?.retryable ?? defaultRetryable;
    this.retryAfterSec = options?.retryAfterSec;
    this.errorSource = options?.errorSource ?? 'gemini';
  }
}

export type GeminiPrebuiltVoiceName = 'Kore' | 'Puck' | 'Charon' | 'Fenrir' | 'Zephyr';

export interface SynthesizeSpeechOptions {
  text: string;
  voiceName: GeminiPrebuiltVoiceName;
  stylePrompt?: string;
  language?: string;
  signal?: AbortSignal;
}

export interface SynthesizeSpeechResult {
  audioBase64: string;
  mimeType: string;
  voiceName: GeminiPrebuiltVoiceName;
  model: string;
  inputTokens: number;
  outputTokens: number;
}

export interface AIProvider {
  readonly id: 'gemini' | 'openai';
  readonly displayName: string;
  readonly model: string;
  isConfigured(): boolean;
  streamChat(options: StreamChatOptions): AsyncGenerator<string, void, unknown>;
  generateTitle(firstUserMessage: string, signal?: AbortSignal): Promise<{
    title: string;
    inputTokens: number;
    outputTokens: number;
  }>;
  transcribeAudio(options: TranscribeAudioOptions): Promise<TranscribeAudioResult>;
  synthesizeSpeech?(options: SynthesizeSpeechOptions): Promise<SynthesizeSpeechResult>;
  probeProjectQuota?(): Promise<void>;
}

