/**
 * Lightweight, zero-dependency multilingual detector and per-turn language directive
 * generator for NexGPT AI.
 *
 * Ensures Gemini responds in the exact language of the user's latest message
 * (including English, Hindi, Marathi, Urdu, Arabic, French, Spanish, Chinese,
 * Japanese, Korean, and other Gemini-supported languages), supports natural
 * mid-conversation language switching, handles code-switching gracefully, and
 * honors explicit user requests to reply in a different language.
 */

export interface DetectedLanguageResult {
  languageName: string;
  scriptHint?: string;
  isExplicitOverride: boolean;
  explicitTargetLanguage?: string;
  isMixedScript: boolean;
  confidence: 'high' | 'medium' | 'low';
}

const EXPLICIT_OVERRIDE_PATTERNS: Array<{ regex: RegExp; langGroup?: number; fixedLang?: string }> = [
  {
    regex:
      /\b(?:reply|respond|answer|write|explain|translate|speak|talk|say\s+it|give\s+(?:me\s+)?(?:the\s+)?answer)\s+(?:in|into|to)\s+(english|hindi|urdu|marathi|arabic|french|spanish|chinese|mandarin|japanese|korean|german|portuguese|italian|russian|bengali|gujarati|tamil|telugu|punjabi|turkish|indonesian|malay|dutch|polish|vietnamese|thai)\b/i,
    langGroup: 1,
  },
  {
    regex: /\b(?:in|into)\s+(english|hindi|urdu|marathi|arabic|french|spanish|chinese|mandarin|japanese|korean|german|portuguese|italian|russian|bengali|gujarati|tamil|telugu|punjabi|turkish)(?:\s+(?:please|pls))?\s*[?.!]*$/i,
    langGroup: 1,
  },
  { regex: /हिंदी\s*में|हिन्दी\s*में/, fixedLang: 'Hindi' },
  { regex: /मराठीत|मराठी\s*मध्ये/, fixedLang: 'Marathi' },
  { regex: /اردو\s*میں/, fixedLang: 'Urdu' },
  { regex: /بالعربية|بالعربي/, fixedLang: 'Arabic' },
  { regex: /\ben\s+français\b/i, fixedLang: 'French' },
  { regex: /\ben\s+español\b/i, fixedLang: 'Spanish' },
  { regex: /用中文|中文回答/, fixedLang: 'Chinese' },
  { regex: /日本語で/, fixedLang: 'Japanese' },
];

const MARATHI_LEXICAL_RE =
  /(?:ळ|ऱ|(?<![\u0900-\u097F])(?:आहे|आहेत|नाही|तुम्ही|तुमचे|तुमचं|माझे|माझं|कसे|कसा|कशी|काय|मराठी|मध्ये|आणि|सांगा|आहात|करतो|करते|झाले|झालं|हवे|हवं|मला|तुला|आपण|होते|होतं|करा|द्या|येते|जाते|माहिती|बद्दल)(?![\u0900-\u097F]))/gu;

const HINDI_LEXICAL_RE =
  /(?<![\u0900-\u097F])(?:है|हैं|नहीं|क्या|कैसे|कैसा|कैसी|मेरा|मेरी|मेरे|आप|आपका|और|बताओ|बताइए|बताएं|हिंदी|हिन्दी|में|के|लिए|क्यों|कब|कहाँ|कहां|करो|कीजिए|मुझे|तुम|हम|था|थी|थे|समझाओ)(?![\u0900-\u097F])/gu;

const URDU_SPECIFIC_CHAR_RE = /[پچژٹڈڑںےھگک]/u;
const URDU_LEXICAL_RE =
  /(?<![\u0600-\u06FF])(?:ہے|ہیں|نہیں|کیا|کیسے|میرا|میری|آپ|اردو|میں|بتائیں|اور|کے|لیے|مجھے|ہوں|کرنا|کریں|تھا|تھی)(?![\u0600-\u06FF])/gu;

const FRENCH_MARKERS_RE =
  /\b(?:bonjour|salut|merci|comment|pourquoi|qu'est-ce|avec|dans|pour|vous|nous|suis|est-ce|très|bien|aussi|peux|pouvez|veux|voudrais|français|quel|quelle|quels|quelles|où|être|avoir|faire)\b/i;

const SPANISH_MARKERS_RE =
  /\b(?:hola|gracias|cómo|como\s+estás|por\s+qué|porque|buenos\s+días|buenas\s+tardes|puedes|puedo|quiero|español|dónde|cuál|cuándo|quién|para|también|muy|bien|tengo|hacer|explica|explícame)\b/i;

const GERMAN_MARKERS_RE =
  /\b(?:hallo|danke|wie\s+geht|warum|bitte|kannst|können|ich\s+bin|nicht|und|oder|für|mit|über|deutsch|erkläre|was\s+ist|welche|haben|sein)\b/i;

const PORTUGUESE_MARKERS_RE =
  /\b(?:olá|ola|obrigado|obrigada|como\s+você|você|vocês|por\s+que|português|não|nao|também|muito|bem|pode|quero|explica|qual|onde|fazer)\b/i;

const ITALIAN_MARKERS_RE =
  /\b(?:ciao|grazie|come\s+stai|perché|perche|puoi|voglio|italiano|molto|bene|anche|cosa|dove|quando|spiega|spiegami|sono|essere)\b/i;

const TURKISH_MARKERS_RE =
  /\b(?:merhaba|teşekkür|nasılsın|neden|nasıl|türkçe|evet|hayır|lütfen|bana|anlat|nedir|için|çok|güzel)\b/i;

const INDONESIAN_MARKERS_RE =
  /\b(?:halo|terima\s+kasih|apa\s+kabar|bagaimana|mengapa|tolong|jelaskan|saya|kamu|tidak|bisa|dengan|untuk|adalah|yang)\b/i;

const ROMANIZED_HINDI_URDU_RE =
  /\b(?:kya|kaise|kaisa|kaisi|mera|meri|mere|aap|aapka|tum|tumhara|nahi|nahin|hain|hai|batao|bataiye|samjhao|samjha|kyun|kyu|kab|kahan|kaha|shukriya|dhanyavaad|namaste|salam|assalam|bhai|yaar|theek|thik|accha|achha|bohot|bahut|mein|hum|mujhe|tujhe|karo|karna|chahiye)\b/gi;

const ROMANIZED_MARATHI_RE =
  /\b(?:kasa|kashi|kase|aahe|aahet|nahi|tumhi|majha|majhi|majhe|sanga|krupa|dhanyawad|namaskar|kay\s+chalay|kuthla|kuthe|aani|mala|tula)\b/gi;

function capitalizeLanguage(raw: string): string {
  const cleaned = raw.trim();
  if (!cleaned) return '';
  if (cleaned.toLowerCase() === 'mandarin') return 'Chinese';
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1).toLowerCase();
}

function stripAttachmentPrefix(text: string): string {
  return text
    .replace(/^\[Attached:[^\]]*\]\s*/i, '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .trim();
}

function countMatches(text: string, regex: RegExp): number {
  const matches = text.match(regex);
  return matches ? matches.length : 0;
}

export function detectMessageLanguage(
  rawText: string,
  voiceDetectedLanguage?: string
): DetectedLanguageResult {
  const cleaned = stripAttachmentPrefix(rawText || '');

  // 1. Check if the user explicitly requested a specific output language
  for (const rule of EXPLICIT_OVERRIDE_PATTERNS) {
    const match = cleaned.match(rule.regex);
    if (match) {
      const target = rule.fixedLang || (rule.langGroup ? capitalizeLanguage(match[rule.langGroup]) : '');
      if (target) {
        return {
          languageName: target,
          isExplicitOverride: true,
          explicitTargetLanguage: target,
          isMixedScript: false,
          confidence: 'high',
        };
      }
    }
  }

  // 2. Count characters across major Unicode scripts
  const devanagariCount = countMatches(cleaned, /[\u0900-\u097F]/g);
  const arabicScriptCount = countMatches(cleaned, /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/g);
  const hiraganaKatakanaCount = countMatches(cleaned, /[\u3040-\u30FF]/g);
  const cjkCount = countMatches(cleaned, /[\u4E00-\u9FFF]/g);
  const hangulCount = countMatches(cleaned, /[\uAC00-\uD7AF\u1100-\u11FF]/g);
  const cyrillicCount = countMatches(cleaned, /[\u0400-\u04FF]/g);
  const bengaliCount = countMatches(cleaned, /[\u0980-\u09FF]/g);
  const gujaratiCount = countMatches(cleaned, /[\u0A80-\u0AFF]/g);
  const gurmukhiCount = countMatches(cleaned, /[\u0A00-\u0A7F]/g);
  const tamilCount = countMatches(cleaned, /[\u0B80-\u0BFF]/g);
  const teluguCount = countMatches(cleaned, /[\u0C00-\u0C7F]/g);
  const kannadaCount = countMatches(cleaned, /[\u0C80-\u0CFF]/g);
  const malayalamCount = countMatches(cleaned, /[\u0D00-\u0D7F]/g);
  const thaiCount = countMatches(cleaned, /[\u0E00-\u0E7F]/g);
  const greekCount = countMatches(cleaned, /[\u0370-\u03FF]/g);
  const hebrewCount = countMatches(cleaned, /[\u0590-\u05FF]/g);
  const latinCount = countMatches(cleaned, /[A-Za-zÀ-ÖØ-öø-ÿ]/g);

  const nonLatinTotal =
    devanagariCount +
    arabicScriptCount +
    hiraganaKatakanaCount +
    cjkCount +
    hangulCount +
    cyrillicCount +
    bengaliCount +
    gujaratiCount +
    gurmukhiCount +
    tamilCount +
    teluguCount +
    kannadaCount +
    malayalamCount +
    thaiCount +
    greekCount +
    hebrewCount;

  const isMixedScript = nonLatinTotal >= 3 && latinCount >= 6;

  // 3. Script-first classification (very high accuracy for non-Latin scripts)
  if (devanagariCount >= 2 && devanagariCount >= arabicScriptCount && devanagariCount >= cjkCount) {
    const voiceLower = (voiceDetectedLanguage || '').toLowerCase();
    const marathiHits = countMatches(cleaned, MARATHI_LEXICAL_RE);
    const hindiHits = countMatches(cleaned, HINDI_LEXICAL_RE);
    const looksMarathi =
      voiceLower.includes('marathi') ||
      /[ळऱ]/.test(cleaned) ||
      (marathiHits > 0 && marathiHits >= hindiHits);
    return {
      languageName: looksMarathi ? 'Marathi' : 'Hindi',
      scriptHint: 'Devanagari',
      isExplicitOverride: false,
      isMixedScript,
      confidence: 'high',
    };
  }

  if (arabicScriptCount >= 2 && arabicScriptCount >= devanagariCount) {
    const voiceLower = (voiceDetectedLanguage || '').toLowerCase();
    const urduHits = countMatches(cleaned, URDU_LEXICAL_RE);
    const looksUrdu =
      voiceLower.includes('urdu') ||
      URDU_SPECIFIC_CHAR_RE.test(cleaned) ||
      urduHits > 0;
    return {
      languageName: looksUrdu ? 'Urdu' : 'Arabic',
      scriptHint: looksUrdu ? 'Urdu Perso-Arabic script' : 'Arabic script',
      isExplicitOverride: false,
      isMixedScript,
      confidence: 'high',
    };
  }

  if (hiraganaKatakanaCount >= 1) {
    return {
      languageName: 'Japanese',
      scriptHint: 'Japanese',
      isExplicitOverride: false,
      isMixedScript,
      confidence: 'high',
    };
  }

  if (cjkCount >= 2) {
    const voiceLower = (voiceDetectedLanguage || '').toLowerCase();
    return {
      languageName: voiceLower.includes('japanese') ? 'Japanese' : 'Chinese',
      scriptHint: voiceLower.includes('japanese') ? 'Japanese' : 'Chinese',
      isExplicitOverride: false,
      isMixedScript,
      confidence: 'high',
    };
  }

  if (hangulCount >= 2) {
    return {
      languageName: 'Korean',
      scriptHint: 'Hangul',
      isExplicitOverride: false,
      isMixedScript,
      confidence: 'high',
    };
  }

  const otherScripts: Array<[number, string]> = [
    [bengaliCount, 'Bengali'],
    [gujaratiCount, 'Gujarati'],
    [gurmukhiCount, 'Punjabi'],
    [tamilCount, 'Tamil'],
    [teluguCount, 'Telugu'],
    [kannadaCount, 'Kannada'],
    [malayalamCount, 'Malayalam'],
    [cyrillicCount, 'Russian'],
    [thaiCount, 'Thai'],
    [greekCount, 'Greek'],
    [hebrewCount, 'Hebrew'],
  ];

  const topOther = otherScripts.sort((a, b) => b[0] - a[0])[0];
  if (topOther && topOther[0] >= 2) {
    return {
      languageName: topOther[1],
      isExplicitOverride: false,
      isMixedScript,
      confidence: 'high',
    };
  }

  // 4. If voice transcription provided a specific non-English language, trust it when Latin/short text matches
  if (voiceDetectedLanguage && voiceDetectedLanguage.trim()) {
    const normalizedVoice = capitalizeLanguage(voiceDetectedLanguage.split(/[,(/]/)[0]);
    if (normalizedVoice && normalizedVoice !== 'Unknown' && normalizedVoice !== 'Auto') {
      return {
        languageName: normalizedVoice,
        isExplicitOverride: false,
        isMixedScript: false,
        confidence: 'medium',
      };
    }
  }

  // 5. Latin-script language detection
  if (latinCount >= 3) {
    if (FRENCH_MARKERS_RE.test(cleaned) || /[éèêëàâçîïôùûüœ]/i.test(cleaned)) {
      if (FRENCH_MARKERS_RE.test(cleaned)) {
        return {
          languageName: 'French',
          isExplicitOverride: false,
          isMixedScript: false,
          confidence: 'medium',
        };
      }
    }
    if (SPANISH_MARKERS_RE.test(cleaned) || /[¿¡ñ]/i.test(cleaned)) {
      return {
        languageName: 'Spanish',
        isExplicitOverride: false,
        isMixedScript: false,
        confidence: 'medium',
      };
    }
    if (GERMAN_MARKERS_RE.test(cleaned) || /[äöüß]/i.test(cleaned)) {
      if (GERMAN_MARKERS_RE.test(cleaned)) {
        return {
          languageName: 'German',
          isExplicitOverride: false,
          isMixedScript: false,
          confidence: 'medium',
        };
      }
    }
    if (PORTUGUESE_MARKERS_RE.test(cleaned) || /[ãõç]/i.test(cleaned)) {
      if (PORTUGUESE_MARKERS_RE.test(cleaned)) {
        return {
          languageName: 'Portuguese',
          isExplicitOverride: false,
          isMixedScript: false,
          confidence: 'medium',
        };
      }
    }
    if (ITALIAN_MARKERS_RE.test(cleaned)) {
      return {
        languageName: 'Italian',
        isExplicitOverride: false,
        isMixedScript: false,
        confidence: 'medium',
      };
    }
    if (TURKISH_MARKERS_RE.test(cleaned) || /[ğşşıİçöü]/u.test(cleaned)) {
      if (TURKISH_MARKERS_RE.test(cleaned)) {
        return {
          languageName: 'Turkish',
          isExplicitOverride: false,
          isMixedScript: false,
          confidence: 'medium',
        };
      }
    }
    if (INDONESIAN_MARKERS_RE.test(cleaned)) {
      return {
        languageName: 'Indonesian',
        isExplicitOverride: false,
        isMixedScript: false,
        confidence: 'medium',
      };
    }

    const romanizedMarathiHits = countMatches(cleaned, ROMANIZED_MARATHI_RE);
    const romanizedHindiUrduHits = countMatches(cleaned, ROMANIZED_HINDI_URDU_RE);
    if (romanizedMarathiHits >= 2 && romanizedMarathiHits >= romanizedHindiUrduHits) {
      return {
        languageName: 'Marathi (Romanized / Hinglish)',
        isExplicitOverride: false,
        isMixedScript: true,
        confidence: 'medium',
      };
    }
    if (romanizedHindiUrduHits >= 2) {
      return {
        languageName: 'Hindi/Urdu (Romanized / Hinglish)',
        isExplicitOverride: false,
        isMixedScript: true,
        confidence: 'medium',
      };
    }

    return {
      languageName: 'English',
      isExplicitOverride: false,
      isMixedScript: false,
      confidence: 'medium',
    };
  }

  return {
    languageName: 'the same language as the user message',
    isExplicitOverride: false,
    isMixedScript: false,
    confidence: 'low',
  };
}

/**
 * Generates a concise per-turn language directive to attach to Gemini's system instruction.
 */
export function buildPerTurnLanguageInstruction(
  latestUserMessage: string,
  voiceDetectedLanguage?: string
): { detection: DetectedLanguageResult; directive: string } {
  const detection = detectMessageLanguage(latestUserMessage, voiceDetectedLanguage);

  if (detection.isExplicitOverride && detection.explicitTargetLanguage) {
    return {
      detection,
      directive: `ACTIVE TURN LANGUAGE DIRECTIVE: The user explicitly requested a response in ${detection.explicitTargetLanguage}. Respond naturally and clearly in ${detection.explicitTargetLanguage}.`,
    };
  }

  if (detection.confidence === 'high') {
    const mixedNote = detection.isMixedScript
      ? ' The user mixed some technical or secondary-language words; respond primarily in this language while keeping natural technical terms intact.'
      : '';
    const scriptNote = detection.scriptHint ? ` using natural ${detection.scriptHint}` : '';
    return {
      detection,
      directive: `ACTIVE TURN LANGUAGE DIRECTIVE: The user's latest message is in ${detection.languageName}. Respond in ${detection.languageName}${scriptNote}. Do NOT switch to English or translate the user's question into English unless they explicitly ask for English.${mixedNote}`,
    };
  }

  if (detection.confidence === 'medium') {
    const mixedNote = detection.isMixedScript
      ? ' Match the user’s conversational register and natural code-switching cleanly without forcing formal English.'
      : '';
    return {
      detection,
      directive: `ACTIVE TURN LANGUAGE DIRECTIVE: The user's latest message appears to be in ${detection.languageName}. Respond in the exact same language as the user's latest message (switching cleanly even if earlier turns used a different language).${mixedNote}`,
    };
  }

  return {
    detection,
    directive: `ACTIVE TURN LANGUAGE DIRECTIVE: Automatically match the exact language and script of the user's latest message. Never force English unless the user wrote in English or explicitly asked for English.`,
  };
}
