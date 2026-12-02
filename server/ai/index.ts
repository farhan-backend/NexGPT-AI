import { GeminiAIProvider } from './geminiProvider.ts';
import type { AIProvider } from './types.ts';

const geminiProvider = new GeminiAIProvider();

/**
 * Centralized AI provider resolver.
 * Strictly uses Gemini (`gemini-3.5-flash-lite`) with no automatic switching.
 */
export function getActiveAIProvider(): AIProvider {
  return geminiProvider;
}
