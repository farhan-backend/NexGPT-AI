import {
  CONTINUE_GENERATION_PROMPT,
  NEXGPT_SYSTEM_INSTRUCTION,
  TITLE_SYSTEM_INSTRUCTION,
} from './systemPrompt.ts';
import { AIProviderError } from './types.ts';
import type { AIProvider, ChatMessagePayload, StreamChatOptions } from './types.ts';

function getOpenAIKey(): string | undefined {
  const key = process.env.OPENAI_API_KEY?.trim();
  return key && key.length > 0 ? key : undefined;
}

function getOpenAIModel(): string {
  return process.env.OPENAI_MODEL?.trim() || 'gpt-4o-mini';
}

export class OpenAIAIProvider implements AIProvider {
  public readonly id = 'openai' as const;
  public readonly displayName = 'OpenAI';
  public readonly model = 'gpt-4o-mini';

  public isConfigured(): boolean {
    return Boolean(getOpenAIKey());
  }

  public async *streamChat(options: StreamChatOptions): AsyncGenerator<string, void, unknown> {
    const apiKey = getOpenAIKey();
    if (!apiKey) {
      throw new AIProviderError(
        'INVALID_CONFIG',
        'OpenAI provider is selected, but OPENAI_API_KEY is not configured on the server.',
        503
      );
    }

    const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
      { role: 'system', content: NEXGPT_SYSTEM_INSTRUCTION },
      ...options.messages.map((m: ChatMessagePayload) => ({
        role: m.role,
        content: m.content,
      })),
    ];

    if (options.mode === 'continue') {
      messages.push({ role: 'user', content: CONTINUE_GENERATION_PROMPT });
    }

    const response = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: getOpenAIModel(),
        messages,
        stream: true,
      }),
      signal: options.signal,
    });

    if (!response.ok || !response.body) {
      if (response.status === 401 || response.status === 403) {
        throw new AIProviderError('INVALID_CONFIG', 'Invalid OpenAI API credentials on the server.', 401);
      }
      if (response.status === 429) {
        throw new AIProviderError('RATE_LIMIT', 'OpenAI rate limit reached. Please wait and retry.', 429);
      }
      throw new AIProviderError('UNAVAILABLE', 'Unable to reach the configured AI provider.', 502);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let produced = false;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice(5).trim();
        if (payload === '[DONE]') return;
        try {
          const parsed = JSON.parse(payload) as {
            choices?: Array<{ delta?: { content?: string } }>;
          };
          const delta = parsed.choices?.[0]?.delta?.content;
          if (delta) {
            produced = true;
            yield delta;
          }
        } catch {
          // Skip partial JSON frames
        }
      }
    }

    if (!produced && !options.signal?.aborted) {
      throw new AIProviderError('EMPTY_RESPONSE', 'No response text was received. Please try again.', 502);
    }
  }

  public async generateTitle(
    firstUserMessage: string,
    signal?: AbortSignal
  ): Promise<{ title: string; inputTokens: number; outputTokens: number }> {
    const apiKey = getOpenAIKey();
    if (!apiKey) return { title: '', inputTokens: 0, outputTokens: 0 };

    try {
      const response = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: getOpenAIModel(),
          messages: [
            { role: 'system', content: TITLE_SYSTEM_INSTRUCTION },
            { role: 'user', content: firstUserMessage.trim().slice(0, 600) },
          ],
          max_tokens: 24,
        }),
        signal,
      });

      if (!response.ok) return { title: '', inputTokens: 0, outputTokens: 0 };
      const data = (await response.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const raw = (data.choices?.[0]?.message?.content ?? '')
        .replace(/[\r\n]+/g, ' ')
        .replace(/^["'`#\-\s]+|["'`.\s]+$/g, '')
        .trim();
      return { title: raw.slice(0, 72), inputTokens: 0, outputTokens: 0 };
    } catch {
      return { title: '', inputTokens: 0, outputTokens: 0 };
    }
  }

  public async transcribeAudio(): Promise<{
    text: string;
    model: string;
    inputTokens: number;
    outputTokens: number;
  }> {
    throw new AIProviderError(
      'UNAVAILABLE',
      'Server audio transcription requires the Gemini AI provider.',
      501
    );
  }
}
