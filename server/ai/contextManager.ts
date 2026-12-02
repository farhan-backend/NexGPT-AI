import type { ChatMessagePayload } from './types.ts';

/**
 * Estimates token count for text (~3.8 characters per token for English/multilingual text).
 */
export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 3.8);
}

/**
 * Condenses large interactive ```nexgpt-ui JSON blocks in much older assistant messages
 * only when token budgeting is needed, so multi-turn conversations preserve factual context
 * without re-sending bulky UI schema boilerplate.
 */
function condenseOlderAssistantContent(content: string): string {
  return content.replace(/```nexgpt-ui\s*([\s\S]*?)```/g, (_match, jsonBody: string) => {
    try {
      const parsed = JSON.parse(jsonBody.trim()) as {
        type?: string;
        title?: string;
        question?: string;
        items?: Array<{ label?: string; text?: string; value?: unknown }>;
        steps?: Array<{ title?: string; period?: string }>;
        data?: Array<{ name?: string; value?: unknown }>;
      };
      const label = parsed.title || parsed.question || parsed.type || 'Interactive Block';
      if (Array.isArray(parsed.items)) {
        const summaryItems = parsed.items
          .slice(0, 8)
          .map((it) => it.label || it.text || '')
          .filter(Boolean)
          .join('; ');
        return `[Summary of ${label}: ${summaryItems}]`;
      }
      if (Array.isArray(parsed.steps)) {
        const summarySteps = parsed.steps
          .slice(0, 8)
          .map((s) => `${s.period ? s.period + ': ' : ''}${s.title || ''}`)
          .filter(Boolean)
          .join(' -> ');
        return `[Summary of ${label}: ${summarySteps}]`;
      }
      if (Array.isArray(parsed.data)) {
        const summaryData = parsed.data
          .slice(0, 8)
          .map((d) => `${d.name}: ${d.value}`)
          .join(', ');
        return `[Chart ${label}: ${summaryData}]`;
      }
      return `[Interactive Block: ${label}]`;
    } catch {
      return '[Interactive UI Block]';
    }
  });
}

export interface OptimizedContextResult {
  messages: ChatMessagePayload[];
  estimatedInputTokens: number;
  wasSummarized: boolean;
  originalMessageCount: number;
  budgetTokens: number;
}

const DEFAULT_GENEROUS_CONTEXT_TOKEN_BUDGET = 128_000;
const MIN_CONTEXT_TOKEN_BUDGET = 8_000;
const MAX_CONTEXT_TOKEN_BUDGET = 900_000;
const RECENT_FULL_FIDELITY_COUNT = 40;
const SYSTEM_AND_ATTACHMENT_RESERVE_TOKENS = 4_000;

function estimateMessageTokens(m: ChatMessagePayload): number {
  return estimateTextTokens(m.content) + (m.attachmentIds ? m.attachmentIds.length * 750 : 0);
}

/**
 * Intelligent conversation context management with generous token budgeting:
 * 1. Deduplicates consecutive identical user messages from any prior aborted/retried turns.
 * 2. Preserves long conversations verbatim without unnecessary truncation whenever they fit
 *    within the configured `maxInputTokens` budget (default: 128,000 tokens).
 * 3. Only condenses older interactive UI JSON blocks first if approaching the budget.
 * 4. Only summarizes much older turns when the conversation genuinely exceeds the token budget,
 *    preserving recent full-fidelity turns (up to 40) and all earlier attachment references.
 */
export function optimizeConversationContext(
  rawMessages: ChatMessagePayload[],
  configuredMaxInputTokens?: number
): OptimizedContextResult {
  const originalMessageCount = rawMessages.length;
  const effectiveBudget = Math.min(
    MAX_CONTEXT_TOKEN_BUDGET,
    Math.max(
      MIN_CONTEXT_TOKEN_BUDGET,
      Math.floor((configuredMaxInputTokens ?? DEFAULT_GENEROUS_CONTEXT_TOKEN_BUDGET) - SYSTEM_AND_ATTACHMENT_RESERVE_TOKENS)
    )
  );

  // Step 1: Clean and deduplicate consecutive identical user messages
  const cleaned: ChatMessagePayload[] = [];
  for (const msg of rawMessages) {
    const trimmed = msg.content.trim();
    const hasAttachments = Array.isArray(msg.attachmentIds) && msg.attachmentIds.length > 0;
    if (!trimmed && !hasAttachments) continue;

    const prev = cleaned[cleaned.length - 1];
    if (
      prev &&
      prev.role === 'user' &&
      msg.role === 'user' &&
      prev.content.trim() === trimmed &&
      JSON.stringify(prev.attachmentIds || []) === JSON.stringify(msg.attachmentIds || [])
    ) {
      continue;
    }

    cleaned.push({
      role: msg.role,
      content: trimmed,
      attachmentIds: hasAttachments ? msg.attachmentIds : undefined,
    });
  }

  // Ensure the history starts with a 'user' message as required by Gemini multi-turn contents
  while (cleaned.length > 0 && cleaned[0].role !== 'user') {
    cleaned.shift();
  }

  if (cleaned.length === 0) {
    return {
      messages: [],
      estimatedInputTokens: 0,
      wasSummarized: false,
      originalMessageCount,
      budgetTokens: effectiveBudget,
    };
  }

  // Fast path: If the entire full-fidelity conversation fits within budget, preserve EVERY message verbatim!
  const rawTotalTokens = cleaned.reduce((sum, m) => sum + estimateMessageTokens(m), 0);
  if (rawTotalTokens <= effectiveBudget) {
    return {
      messages: cleaned,
      estimatedInputTokens: rawTotalTokens,
      wasSummarized: false,
      originalMessageCount,
      budgetTokens: effectiveBudget,
    };
  }

  // Step 2: Light optimization — condense bulky nexgpt-ui JSON schemas in older assistant messages (> 8 back)
  const cutoffForFullUiBlocks = Math.max(0, cleaned.length - 8);
  const uiCondensed: ChatMessagePayload[] = cleaned.map((msg, idx) => {
    if (msg.role === 'assistant' && idx < cutoffForFullUiBlocks) {
      return {
        ...msg,
        content: condenseOlderAssistantContent(msg.content),
      };
    }
    return msg;
  });

  const condensedTotalTokens = uiCondensed.reduce((sum, m) => sum + estimateMessageTokens(m), 0);
  if (condensedTotalTokens <= effectiveBudget) {
    return {
      messages: uiCondensed,
      estimatedInputTokens: condensedTotalTokens,
      wasSummarized: false,
      originalMessageCount,
      budgetTokens: effectiveBudget,
    };
  }

  // Step 3: Dynamic sliding window — keep as many recent full-fidelity turns as fit within 80% of budget
  // (up to RECENT_FULL_FIDELITY_COUNT, always keeping at least the latest 4 turns)
  const recentTargetBudget = Math.floor(effectiveBudget * 0.8);
  const recentMessages: ChatMessagePayload[] = [];
  let recentTokens = 0;

  for (let i = uiCondensed.length - 1; i >= 0; i--) {
    const candidate = uiCondensed[i];
    const candidateTokens = estimateMessageTokens(candidate);
    const mustKeep = recentMessages.length < 4;
    const withinTurnLimit = recentMessages.length < RECENT_FULL_FIDELITY_COUNT;

    if (mustKeep || (withinTurnLimit && recentTokens + candidateTokens <= recentTargetBudget)) {
      recentMessages.unshift(candidate);
      recentTokens += candidateTokens;
    } else {
      break;
    }
  }

  const olderCount = uiCondensed.length - recentMessages.length;
  if (olderCount <= 0) {
    return {
      messages: recentMessages,
      estimatedInputTokens: recentTokens,
      wasSummarized: false,
      originalMessageCount,
      budgetTokens: effectiveBudget,
    };
  }

  const olderMessages = uiCondensed.slice(0, olderCount);

  // Collect all attachmentIds from older messages so document retrieval remains available for follow-ups
  const inheritedAttachmentIds = new Set<string>();
  const summaryLines: string[] = [];

  for (let i = 0; i < olderMessages.length; i++) {
    const m = olderMessages[i];
    if (m.attachmentIds) {
      m.attachmentIds.forEach((id) => inheritedAttachmentIds.add(id));
    }
    const roleLabel = m.role === 'user' ? 'User' : 'Assistant';
    const maxExcerpt = m.role === 'user' ? 420 : 520;
    const compactText = m.content.replace(/\s+/g, ' ').trim().slice(0, maxExcerpt);
    summaryLines.push(
      `- ${roleLabel}: ${compactText}${m.content.length > maxExcerpt ? '...' : ''}`
    );
  }

  const summaryBlock = [
    `[Earlier Conversation Context Summary (${olderMessages.length} earlier messages preserved):`,
    ...summaryLines.slice(-30),
    `End of Earlier Context Summary — continue the conversation naturally based on both this summary and the recent messages below.]`,
  ].join('\n');

  const syntheticSummaryUserMsg: ChatMessagePayload = {
    role: 'user',
    content: summaryBlock,
    attachmentIds:
      inheritedAttachmentIds.size > 0
        ? Array.from(inheritedAttachmentIds).slice(0, 8)
        : undefined,
  };

  const syntheticSummaryAckMsg: ChatMessagePayload = {
    role: 'assistant',
    content:
      'Understood. I have the full context from our earlier conversation and any attached documents.',
  };

  const finalMessages: ChatMessagePayload[] = [
    syntheticSummaryUserMsg,
    syntheticSummaryAckMsg,
    ...recentMessages,
  ];

  const finalTokens = finalMessages.reduce((sum, m) => sum + estimateMessageTokens(m), 0);

  return {
    messages: finalMessages,
    estimatedInputTokens: finalTokens,
    wasSummarized: true,
    originalMessageCount,
    budgetTokens: effectiveBudget,
  };
}
