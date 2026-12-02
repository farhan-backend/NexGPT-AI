/**
 * Centralized AI Model Configuration for NexGPT AI.
 *
 * TEXT & MULTIMODAL MODEL:
 * Conversational chat, titles, memory, link understanding, and audio transcription remain locked on
 * `gemini-3.5-flash-lite`.
 */

export const NEXGPT_AI_MODEL = 'gemini-3.5-flash-lite' as const;

export interface VerifiedModelCapabilities {
  model: typeof NEXGPT_AI_MODEL;
  displayName: string;
  version: string;
  verifiedWithApi: boolean;
  lastVerifiedAt: number | null;
  inputTokenLimit: number;
  outputTokenLimit: number;
  supportedActions: string[];
  verificationNote: string;
}

export const DEFAULT_MODEL_CAPABILITIES: VerifiedModelCapabilities = {
  model: NEXGPT_AI_MODEL,
  displayName: 'Gemini 3.5 Flash-Lite',
  version: '3.5',
  verifiedWithApi: false,
  lastVerifiedAt: null,
  inputTokenLimit: 1_048_576,
  outputTokenLimit: 65_536,
  supportedActions: ['generateContent', 'streamGenerateContent'],
  verificationNote: 'Pending initial Gemini API project verification.',
};

let currentModelCapabilities: VerifiedModelCapabilities = {
  ...DEFAULT_MODEL_CAPABILITIES,
};

export function getActiveModelName(): typeof NEXGPT_AI_MODEL {
  return NEXGPT_AI_MODEL;
}

export function getVerifiedModelCapabilities(): VerifiedModelCapabilities {
  return { ...currentModelCapabilities };
}

export function updateVerifiedModelCapabilities(
  patch: Partial<Omit<VerifiedModelCapabilities, 'model'>>
): VerifiedModelCapabilities {
  currentModelCapabilities = {
    ...currentModelCapabilities,
    ...patch,
    model: NEXGPT_AI_MODEL,
  };
  return getVerifiedModelCapabilities();
}
