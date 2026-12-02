import type { MemoryCategory } from './types.ts';

export interface MemorySafetyVerdict {
  allowed: boolean;
  reason?: string;
  requiresConfirmationWhenImplicit?: boolean;
  sanitizedContent: string;
}

const SECRET_TOKEN_PATTERNS: Array<{ regex: RegExp; label: string }> = [
  { regex: /\bAIza[0-9A-Za-z_-]{20,}\b/, label: 'API key' },
  { regex: /\bsk-[0-9A-Za-z_-]{16,}\b/, label: 'API secret key' },
  { regex: /\bgh[pousr]_[0-9A-Za-z]{20,}\b/, label: 'access token' },
  { regex: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/, label: 'workspace token' },
  { regex: /\bAKIA[0-9A-Z]{16}\b/, label: 'cloud access key' },
  { regex: /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}\b/i, label: 'authentication token' },
  { regex: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/, label: 'JWT token' },
  { regex: /-----BEGIN\s+[A-Z0-9\s]+PRIVATE KEY-----/, label: 'private key' },
  { regex: /\b(?:\d[ -]*?){13,19}\b/, label: 'payment card or account number' },
  { regex: /\b\d{3}-\d{2}-\d{4}\b/, label: 'government ID number' },
];

const SECRET_PHRASE_PATTERNS: Array<{ regex: RegExp; label: string }> = [
  {
    regex: /\b(?:my\s+|the\s+)?(?:password|passcode|passphrase|pin\s*code|atm\s*pin|otp|cvv|cvc)\b(?:\s*(?:is|=|:|for|to)\b|\s+\S+)/i,
    label: 'password or PIN',
  },
  {
    regex: /\b(?:api[\s_-]*key|secret[\s_-]*key|access[\s_-]*token|refresh[\s_-]*token|auth[\s_-]*token|private[\s_-]*key|client[\s_-]*secret)\b(?:\s*(?:is|=|:)\b|\s+\S{8,})/i,
    label: 'API key or token',
  },
  {
    regex: /\b(?:credit\s*card|debit\s*card|bank\s*account|routing\s*number|social\s*security|aadhaar|aadhar|pan\s*card|passport\s*number)\b/i,
    label: 'financial or government ID information',
  },
];

const SENSITIVE_CONTACT_PATTERNS: Array<{ regex: RegExp; label: string }> = [
  {
    regex: /\b(?:home\s+address|street\s+address|my\s+address\s+is|i\s+live\s+at\s+\d+)\b/i,
    label: 'street address',
  },
  {
    regex: /\b(?:\+?\d{1,3}[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/,
    label: 'phone number',
  },
];

const MINOR_AGE_PATTERN = /\b(?:age\s*(?:is|:)?\s*|is\s+)?([1-9]|1[0-7])\s*(?:years?\s*old|yo\b|y\/o\b)?\b/i;

export function normalizeMemoryKey(raw: string, category: MemoryCategory): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '_')
    .replace(/_{2,}/g, '_')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 80);

  if (cleaned && /^[a-z0-9._-]+$/.test(cleaned)) {
    return cleaned;
  }
  const prefix = category.toLowerCase();
  return `${prefix}.fact_${Date.now().toString(36)}`;
}

/**
 * Evaluates a proposed memory entry for security, secret leakage, and minor privacy safeguards.
 * Never allows passwords, API keys, auth tokens, financial numbers, or sensitive contact details.
 */
export function checkMemorySafety(
  rawContent: string,
  options?: { memoryKey?: string; category?: MemoryCategory }
): MemorySafetyVerdict {
  const sanitizedContent = rawContent.replace(/\s+/g, ' ').trim().slice(0, 600);

  if (!sanitizedContent || sanitizedContent.length < 2) {
    return {
      allowed: false,
      reason: 'Memory content is empty.',
      sanitizedContent: '',
    };
  }

  for (const { regex, label } of SECRET_TOKEN_PATTERNS) {
    if (regex.test(sanitizedContent)) {
      return {
        allowed: false,
        reason: `Cannot save sensitive credential (${label}) in personal memory.`,
        sanitizedContent: '',
      };
    }
  }

  for (const { regex, label } of SECRET_PHRASE_PATTERNS) {
    if (regex.test(sanitizedContent)) {
      return {
        allowed: false,
        reason: `Cannot save ${label} in personal memory for your security.`,
        sanitizedContent: '',
      };
    }
  }

  for (const { regex, label } of SENSITIVE_CONTACT_PATTERNS) {
    if (regex.test(sanitizedContent)) {
      return {
        allowed: false,
        reason: `Cannot save private ${label} in personal memory for your privacy.`,
        sanitizedContent: '',
      };
    }
  }

  // Minor privacy safeguard: if age appears to be under 18 or school/grade is mentioned implicitly,
  // require explicit user request or confirmation before storing in long-term memory.
  let requiresConfirmationWhenImplicit = false;
  const keyLower = (options?.memoryKey || '').toLowerCase();
  if (
    keyLower === 'personal.age' ||
    keyLower.startsWith('education.school') ||
    options?.category === 'Personal' ||
    options?.category === 'Education'
  ) {
    if (keyLower === 'personal.age' || /\b(?:age|years?\s*old|school|grade|class\s*\d+)\b/i.test(sanitizedContent)) {
      if (MINOR_AGE_PATTERN.test(sanitizedContent) || /\b(?:school|grade|standard|class)\b/i.test(sanitizedContent)) {
        requiresConfirmationWhenImplicit = true;
      }
    }
  }

  return {
    allowed: true,
    requiresConfirmationWhenImplicit,
    sanitizedContent,
  };
}
