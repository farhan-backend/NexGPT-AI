export type SupportedSpeechLanguageCode =
  | 'en'
  | 'hi'
  | 'mr'
  | 'ur'
  | 'ar'
  | 'fr'
  | 'es'
  | 'de'
  | 'zh'
  | 'ja'
  | 'ko'
  | 'pt'
  | 'ru'
  | 'it'
  | 'bn'
  | 'ta'
  | 'te'
  | 'gu'
  | 'kn'
  | 'ml'
  | 'pa';

export interface DetectedSpeechLanguage {
  code: SupportedSpeechLanguageCode;
  bcp47: string;
  label: string;
  isMixed: boolean;
}

export interface SpeechTextSegment {
  text: string;
  lang: SupportedSpeechLanguageCode;
  bcp47: string;
  label: string;
}

const LATEX_SYMBOL_MAP: Array<[RegExp, string]> = [
  [/\\infty\b/g, ' infinity '],
  [/\\approx\b/g, ' is approximately equal to '],
  [/\\neq\b/g, ' is not equal to '],
  [/\\ne\b/g, ' is not equal to '],
  [/\\leq\b/g, ' is less than or equal to '],
  [/\\le\b/g, ' is less than or equal to '],
  [/\\geq\b/g, ' is greater than or equal to '],
  [/\\ge\b/g, ' is greater than or equal to '],
  [/\\pm\b/g, ' plus or minus '],
  [/\\mp\b/g, ' minus or plus '],
  [/\\times\b/g, ' times '],
  [/\\div\b/g, ' divided by '],
  [/\\cdot\b/g, ' times '],
  [/\\ast\b/g, ' times '],
  [/\\sum\b/g, ' the sum of '],
  [/\\prod\b/g, ' the product of '],
  [/\\int\b/g, ' the integral of '],
  [/\\partial\b/g, ' partial '],
  [/\\nabla\b/g, ' nabla '],
  [/\\rightarrow\b/g, ' leads to '],
  [/\\to\b/g, ' approaches '],
  [/\\Rightarrow\b/g, ' implies '],
  [/\\Leftrightarrow\b/g, ' if and only if '],
  [/\\forall\b/g, ' for all '],
  [/\\exists\b/g, ' there exists '],
  [/\\in\b/g, ' in '],
  [/\\notin\b/g, ' not in '],
  [/\\subset\b/g, ' is a subset of '],
  [/\\subseteq\b/g, ' is a subset of or equal to '],
  [/\\cup\b/g, ' union '],
  [/\\cap\b/g, ' intersection '],
  [/\\pi\b/g, ' pi '],
  [/\\alpha\b/g, ' alpha '],
  [/\\beta\b/g, ' beta '],
  [/\\gamma\b/g, ' gamma '],
  [/\\delta\b/g, ' delta '],
  [/\\Delta\b/g, ' delta '],
  [/\\epsilon\b/g, ' epsilon '],
  [/\\theta\b/g, ' theta '],
  [/\\Theta\b/g, ' theta '],
  [/\\lambda\b/g, ' lambda '],
  [/\\Lambda\b/g, ' lambda '],
  [/\\mu\b/g, ' mu '],
  [/\\sigma\b/g, ' sigma '],
  [/\\Sigma\b/g, ' sigma '],
  [/\\tau\b/g, ' tau '],
  [/\\phi\b/g, ' phi '],
  [/\\Phi\b/g, ' phi '],
  [/\\omega\b/g, ' omega '],
  [/\\Omega\b/g, ' omega '],
  [/\\sin\b/g, ' sine '],
  [/\\cos\b/g, ' cosine '],
  [/\\tan\b/g, ' tangent '],
  [/\\log\b/g, ' log '],
  [/\\ln\b/g, ' natural log '],
  [/\\lim\b/g, ' limit '],
];

const UNICODE_MATH_MAP: Array<[RegExp, string]> = [
  [/≠/g, ' is not equal to '],
  [/≈/g, ' is approximately equal to '],
  [/≤/g, ' is less than or equal to '],
  [/≥/g, ' is greater than or equal to '],
  [/±/g, ' plus or minus '],
  [/×/g, ' times '],
  [/÷/g, ' divided by '],
  [/∞/g, ' infinity '],
  [/√\s*(\d+|[a-zA-Z]+)/g, ' square root of $1 '],
  [/√/g, ' square root of '],
  [/π/g, ' pi '],
  [/α/g, ' alpha '],
  [/β/g, ' beta '],
  [/γ/g, ' gamma '],
  [/Δ/g, ' delta '],
  [/θ/g, ' theta '],
  [/λ/g, ' lambda '],
  [/μ/g, ' mu '],
  [/σ/g, ' sigma '],
  [/ω/g, ' omega '],
  [/Ω/g, ' omega '],
  [/∑/g, ' the sum of '],
  [/∫/g, ' the integral of '],
  [/→/g, ' leads to '],
  [/⇒/g, ' implies '],
  [/²/g, ' squared '],
  [/³/g, ' cubed '],
  [/°C\b/g, ' degrees Celsius '],
  [/°F\b/g, ' degrees Fahrenheit '],
  [/°/g, ' degrees '],
];

/**
 * Converts a single LaTeX math expression into natural spoken phrasing.
 */
function convertMathBlockToSpeech(mathExpr: string): string {
  let expr = mathExpr.trim();
  if (!expr) return '';

  // Remove presentation commands
  expr = expr
    .replace(/\\(?:left|right|big|Big|bigg|Bigg)\b/g, '')
    .replace(/\\(?:text|mathrm|mathbf|mathit|mathsf|mathcal)\{([^{}]*)\}/g, ' $1 ');

  // Fractions: \frac{a}{b} -> a over b (run twice for simple nested fractions)
  for (let i = 0; i < 2; i++) {
    expr = expr.replace(/\\(?:d?frac)\{([^{}]+)\}\{([^{}]+)\}/g, ' $1 over $2 ');
  }

  // Roots: \sqrt[n]{x} and \sqrt{x}
  expr = expr.replace(/\\sqrt\[([^\]]+)\]\{([^{}]+)\}/g, ' the $1 root of $2 ');
  expr = expr.replace(/\\sqrt\{([^{}]+)\}/g, ' the square root of $1 ');

  // Superscripts / Powers
  expr = expr.replace(/\^\{2\}|\^2\b/g, ' squared ');
  expr = expr.replace(/\^\{3\}|\^3\b/g, ' cubed ');
  expr = expr.replace(/\^\{([^{}]+)\}/g, ' to the power of $1 ');
  expr = expr.replace(/\^([a-zA-Z0-9]+)/g, ' to the power of $1 ');

  // Subscripts
  expr = expr.replace(/_\{([^{}]+)\}/g, ' sub $1 ');
  expr = expr.replace(/_([a-zA-Z0-9]+)/g, ' sub $1 ');

  // Known LaTeX symbols
  for (const [pattern, replacement] of LATEX_SYMBOL_MAP) {
    expr = expr.replace(pattern, replacement);
  }

  // Comparison / arithmetic operators inside math context
  expr = expr
    .replace(/!=/g, ' is not equal to ')
    .replace(/<=/g, ' is less than or equal to ')
    .replace(/>=/g, ' is greater than or equal to ')
    .replace(/(?<=[a-zA-Z0-9})\s])\s*=\s*(?=[a-zA-Z0-9({\s-])/g, ' equals ')
    .replace(/(?<=[a-zA-Z0-9})\s])\s*\+\s*(?=[a-zA-Z0-9({\s])/g, ' plus ')
    .replace(/(?<=[a-zA-Z0-9})\s])\s*-\s*(?=[a-zA-Z0-9({\s])/g, ' minus ')
    .replace(/(?<=[a-zA-Z0-9})\s])\s*\*\s*(?=[a-zA-Z0-9({\s])/g, ' times ')
    .replace(/(?<=[0-9a-zA-Z])\s*\/\s*(?=[0-9a-zA-Z])/g, ' over ');

  // Strip leftover braces and backslashes
  expr = expr
    .replace(/\\[a-zA-Z]+/g, ' ')
    .replace(/[{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return expr;
}

/**
 * Cleans Markdown symbols, HTML tags, code fences, URLs, and converts mathematical
 * expressions into natural spoken language while preserving paragraph breaks and sentence structure.
 */
export function cleanMarkdownAndMathForSpeech(rawContent: string): string {
  if (!rawContent || !rawContent.trim()) return '';

  let text = rawContent.replace(/\r\n/g, '\n');

  // 1. Strip internal attachment header notes e.g. "[Attached: photo.png]"
  text = text.replace(/^\[Attached:[^\]]*\]\s*/gi, '');

  // 2. Handle fenced code blocks ```lang ... ``` cleanly without reading backticks aloud
  text = text.replace(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g, (_match, lang, codeBody) => {
    const cleanLang = String(lang || '').trim();
    const trimmedCode = String(codeBody || '')
      .replace(/[`~]/g, '')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, 12)
      .join('. ');
    if (!trimmedCode) return '';
    return cleanLang
      ? `\n\n${cleanLang} code example: ${trimmedCode}.\n\n`
      : `\n\nCode example: ${trimmedCode}.\n\n`;
  });

  // 3. Convert display and inline LaTeX blocks before removing markdown characters
  text = text.replace(/\$\$([\s\S]+?)\$\$/g, (_m, expr) => ` ${convertMathBlockToSpeech(expr)}. `);
  text = text.replace(/\\\[([\s\S]+?)\\\]/g, (_m, expr) => ` ${convertMathBlockToSpeech(expr)}. `);
  text = text.replace(/\\\(([\s\S]+?)\\\)/g, (_m, expr) => ` ${convertMathBlockToSpeech(expr)} `);
  text = text.replace(/(?<!\$)\$(?!\$)([^\n$]+?)\$(?!\$)/g, (_m, expr) => ` ${convertMathBlockToSpeech(expr)} `);

  // Also convert any remaining standalone LaTeX macros outside $...$
  text = text.replace(/\\(?:d?frac)\{([^{}]+)\}\{([^{}]+)\}/g, ' $1 over $2 ');
  text = text.replace(/\\sqrt\{([^{}]+)\}/g, ' the square root of $1 ');
  for (const [pattern, replacement] of LATEX_SYMBOL_MAP) {
    text = text.replace(pattern, replacement);
  }

  // Convert standalone powers like x^2 or 10^6
  text = text.replace(/\b([a-zA-Z0-9]+)\^2\b/g, '$1 squared');
  text = text.replace(/\b([a-zA-Z0-9]+)\^3\b/g, '$1 cubed');
  text = text.replace(/\b([a-zA-Z0-9]+)\^([0-9]+)\b/g, '$1 to the power of $2');

  // Convert Unicode math symbols
  for (const [pattern, replacement] of UNICODE_MATH_MAP) {
    text = text.replace(pattern, replacement);
  }

  // Convert inline comparison operators surrounded by spaces
  text = text
    .replace(/\s!=\s/g, ' is not equal to ')
    .replace(/\s<=\s/g, ' is less than or equal to ')
    .replace(/\s>=\s/g, ' is greater than or equal to ');

  // 4. Strip HTML tags and comments
  text = text.replace(/<!--[\s\S]*?-->/g, ' ');
  text = text.replace(/<[^>]+>/g, ' ');

  // 5. Handle Markdown images and links
  // ![alt](url) -> alt text (if descriptive)
  text = text.replace(/!\[([^\]]*)\]\([^)]+\)/g, (_m, alt) => {
    const cleanAlt = String(alt || '').trim();
    return cleanAlt ? `${cleanAlt}. ` : '';
  });
  // [label](url) -> label
  text = text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1');
  // Bare URLs -> concise spoken domain reference
  text = text.replace(/https?:\/\/([^\s/]+)[^\s)]*/gi, (_m, host) => {
    const cleanHost = String(host || '').replace(/^www\./i, '');
    return cleanHost ? ` ${cleanHost} ` : ' ';
  });

  // 6. Clean Markdown tables: remove separator lines |---|---| and replace pipes with natural pauses
  text = text
    .split('\n')
    .map((line) => {
      const trimmed = line.trim();
      if (/^\|?[\s:-]+\|[\s|:-]*$/.test(trimmed)) {
        return '';
      }
      if (trimmed.includes('|')) {
        return trimmed
          .replace(/^\||\|$/g, '')
          .split('|')
          .map((cell) => cell.trim())
          .filter(Boolean)
          .join(', ');
      }
      return line;
    })
    .join('\n');

  // 7. Strip Markdown headings, blockquotes, horizontal rules, bold/italic/strikethrough, and inline code ticks
  text = text
    .replace(/^\s*#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*(?:[-*_]\s*){3,}$/gm, '')
    .replace(/^\s*[-*•+]\s+/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/\*([^*\n]+)\*/g, '$1')
    .replace(/(?<=\s|^)_([^_\n]+)_(?=\s|[.,!?;:]|$)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/[*_~`#\\]/g, '');

  // 8. Ensure headings and list items end with natural sentence boundary pauses when followed by newlines
  text = text
    .split('\n')
    .map((line) => {
      const cleanedLine = line.replace(/[ \t]+/g, ' ').trim();
      if (!cleanedLine) return '';
      if (!/[.!?।۔؟,:;—–-]$/.test(cleanedLine)) {
        return `${cleanedLine}.`;
      }
      return cleanedLine;
    })
    .join('\n');

  // 9. Collapse multiple blank lines into clean paragraph breaks
  text = text
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();

  return text;
}

const MARATHI_MARKERS =
  /(?:ळ|ऱ|\b(?:आहे|आहेत|नाही|तुम्ही|तुमचे|तुमचा|माझे|माझा|मराठी|आणि|किंवा|म्हणजे|कसे|काय|सांगा|करतो|करते|झाले|झाला|त्यामुळे|आपण|यांचा|साठी|मध्ये|पाहिजे|शकतो|शकता)\b)/u;

const URDU_SCRIPT_CHARS = /[پچژٹڈڑںےھگک]/u;
const URDU_MARKERS =
  /\b(?:ہے|ہیں|نہیں|کیا|آپ|میں|اردو|اور|کے|کی|کا|سے|کو|یہ|وہ|سکتے|سکتا|بہت|شکریہ|بتائیں)\b/u;
const ARABIC_MARKERS =
  /\b(?:في|من|على|إلى|عن|مع|هذا|هذه|الذي|التي|ذلك|كان|كانت|يكون|أو|لا|نعم|ما|كيف|لماذا|مرحبا|شكرا|العربية)\b/u;

const FRENCH_MARKERS =
  /\b(?:le|la|les|des|une|est|sont|dans|pour|avec|sur|pas|plus|vous|nous|mais|comme|cette|tout|faire|être|avoir|français|bonjour|merci|très|aussi|même)\b/gi;
const FRENCH_ACCENTS = /[éèêëàâùûçœæ]/i;

const SPANISH_MARKERS =
  /\b(?:el|la|los|las|una|del|por|para|con|una|son|está|están|como|más|pero|sus|este|esta|todo|hacer|puede|español|hola|gracias|muy|también|qué|cómo)\b/gi;
const SPANISH_ACCENTS = /[ñáéíóúü¿¡]/i;

const GERMAN_MARKERS =
  /\b(?:der|die|das|den|dem|des|ein|eine|einer|eines|und|ist|sind|nicht|mit|auf|für|von|sich|auch|als|nach|wie|über|aber|wird|können|deutsch|hallo|danke|sehr)\b/gi;
const GERMAN_ACCENTS = /[äöüß]/i;

const PORTUGUESE_MARKERS =
  /\b(?:não|são|está|estão|você|vocês|para|com|uma|dos|das|mais|como|mas|seu|sua|isso|isto|muito|também|português|olá|obrigado|obrigada)\b/gi;
const PORTUGUESE_ACCENTS = /[ãõç]/i;

const ITALIAN_MARKERS =
  /\b(?:che|non|per|una|con|sono|della|delle|degli|dello|questo|questa|anche|come|più|tutto|fare|può|italiano|ciao|grazie|molto)\b/gi;

function countRegexMatches(text: string, regex: RegExp): number {
  const matches = text.match(regex);
  return matches ? matches.length : 0;
}

/**
 * Automatically detects the primary language of an AI response or segment
 * across English, Hindi, Marathi, Urdu, Arabic, French, Spanish, German,
 * Chinese, Japanese, Korean, Russian, Portuguese, Italian, and other Gemini TTS languages.
 */
export function detectResponseSpeechLanguage(
  text: string,
  preferredEnglishBcp47: 'en-US' | 'en-GB' = 'en-US'
): DetectedSpeechLanguage {
  const sample = (text || '').trim();
  if (!sample) {
    return {
      code: 'en',
      bcp47: preferredEnglishBcp47,
      label: 'English',
      isMixed: false,
    };
  }

  let latinCount = 0;
  let devanagariCount = 0;
  let arabicUrduCount = 0;
  let cjkIdeographCount = 0;
  let japaneseKanaCount = 0;
  let hangulCount = 0;
  let cyrillicCount = 0;
  let bengaliCount = 0;
  let tamilCount = 0;
  let teluguCount = 0;
  let gujaratiCount = 0;
  let kannadaCount = 0;
  let malayalamCount = 0;
  let gurmukhiCount = 0;

  for (const ch of sample) {
    const cp = ch.codePointAt(0) || 0;
    if (
      (cp >= 0x0041 && cp <= 0x005a) ||
      (cp >= 0x0061 && cp <= 0x007a) ||
      (cp >= 0x00c0 && cp <= 0x024f)
    ) {
      latinCount++;
    } else if (cp >= 0x0900 && cp <= 0x097f) {
      devanagariCount++;
    } else if (
      (cp >= 0x0600 && cp <= 0x06ff) ||
      (cp >= 0x0750 && cp <= 0x077f) ||
      (cp >= 0xfb50 && cp <= 0xfdff) ||
      (cp >= 0xfe70 && cp <= 0xfeff)
    ) {
      arabicUrduCount++;
    } else if ((cp >= 0x3040 && cp <= 0x309f) || (cp >= 0x30a0 && cp <= 0x30ff)) {
      japaneseKanaCount++;
    } else if (
      (cp >= 0x4e00 && cp <= 0x9fff) ||
      (cp >= 0x3400 && cp <= 0x4dbf)
    ) {
      cjkIdeographCount++;
    } else if (
      (cp >= 0xac00 && cp <= 0xd7af) ||
      (cp >= 0x1100 && cp <= 0x11ff) ||
      (cp >= 0x3130 && cp <= 0x318f)
    ) {
      hangulCount++;
    } else if (cp >= 0x0400 && cp <= 0x04ff) {
      cyrillicCount++;
    } else if (cp >= 0x0980 && cp <= 0x09ff) {
      bengaliCount++;
    } else if (cp >= 0x0b80 && cp <= 0x0bff) {
      tamilCount++;
    } else if (cp >= 0x0c00 && cp <= 0x0c7f) {
      teluguCount++;
    } else if (cp >= 0x0a80 && cp <= 0x0aff) {
      gujaratiCount++;
    } else if (cp >= 0x0c80 && cp <= 0x0cff) {
      kannadaCount++;
    } else if (cp >= 0x0d00 && cp <= 0x0d7f) {
      malayalamCount++;
    } else if (cp >= 0x0a00 && cp <= 0x0a7f) {
      gurmukhiCount++;
    }
  }

  const totalLetters =
    latinCount +
    devanagariCount +
    arabicUrduCount +
    cjkIdeographCount +
    japaneseKanaCount +
    hangulCount +
    cyrillicCount +
    bengaliCount +
    tamilCount +
    teluguCount +
    gujaratiCount +
    kannadaCount +
    malayalamCount +
    gurmukhiCount;

  if (totalLetters === 0) {
    return {
      code: 'en',
      bcp47: preferredEnglishBcp47,
      label: 'English',
      isMixed: false,
    };
  }

  const activeScripts = [
    latinCount > 12,
    devanagariCount > 6,
    arabicUrduCount > 6,
    cjkIdeographCount + japaneseKanaCount > 4,
    hangulCount > 4,
    cyrillicCount > 6,
  ].filter(Boolean).length;
  const isMixed = activeScripts > 1;

  // 1. Japanese (Hiragana / Katakana present alongside optional Kanji)
  if (
    japaneseKanaCount > 0 &&
    japaneseKanaCount + cjkIdeographCount >= latinCount * 0.25
  ) {
    return {
      code: 'ja',
      bcp47: 'ja-JP',
      label: 'Japanese',
      isMixed,
    };
  }

  // 2. Chinese (CJK Unified Ideographs without Japanese Kana)
  if (cjkIdeographCount > 0 && cjkIdeographCount >= latinCount * 0.25) {
    return {
      code: 'zh',
      bcp47: 'zh-CN',
      label: 'Chinese',
      isMixed,
    };
  }

  // 3. Korean (Hangul)
  if (hangulCount > 0 && hangulCount >= latinCount * 0.25) {
    return {
      code: 'ko',
      bcp47: 'ko-KR',
      label: 'Korean',
      isMixed,
    };
  }

  // 4. Urdu vs Arabic (Perso-Arabic script)
  if (
    arabicUrduCount > 0 &&
    arabicUrduCount >= devanagariCount &&
    arabicUrduCount >= latinCount * 0.3
  ) {
    if (URDU_SCRIPT_CHARS.test(sample) || (URDU_MARKERS.test(sample) && !ARABIC_MARKERS.test(sample))) {
      return {
        code: 'ur',
        bcp47: 'ur-PK',
        label: 'Urdu',
        isMixed,
      };
    }
    if (ARABIC_MARKERS.test(sample)) {
      return {
        code: 'ar',
        bcp47: 'ar-SA',
        label: 'Arabic',
        isMixed,
      };
    }
    // Default Perso-Arabic script to Urdu if Urdu-specific letters appear, else Arabic
    return {
      code: 'ar',
      bcp47: 'ar-SA',
      label: 'Arabic',
      isMixed,
    };
  }

  // 5. Devanagari (Marathi vs Hindi)
  if (devanagariCount > 0 && devanagariCount >= latinCount * 0.28) {
    if (MARATHI_MARKERS.test(sample)) {
      return {
        code: 'mr',
        bcp47: 'mr-IN',
        label: 'Marathi',
        isMixed,
      };
    }
    return {
      code: 'hi',
      bcp47: 'hi-IN',
      label: 'Hindi',
      isMixed,
    };
  }

  // 6. Other Indian scripts & Cyrillic
  if (bengaliCount > 4 && bengaliCount >= latinCount * 0.3) {
    return { code: 'bn', bcp47: 'bn-IN', label: 'Bengali', isMixed };
  }
  if (tamilCount > 4 && tamilCount >= latinCount * 0.3) {
    return { code: 'ta', bcp47: 'ta-IN', label: 'Tamil', isMixed };
  }
  if (teluguCount > 4 && teluguCount >= latinCount * 0.3) {
    return { code: 'te', bcp47: 'te-IN', label: 'Telugu', isMixed };
  }
  if (gujaratiCount > 4 && gujaratiCount >= latinCount * 0.3) {
    return { code: 'gu', bcp47: 'gu-IN', label: 'Gujarati', isMixed };
  }
  if (kannadaCount > 4 && kannadaCount >= latinCount * 0.3) {
    return { code: 'kn', bcp47: 'kn-IN', label: 'Kannada', isMixed };
  }
  if (malayalamCount > 4 && malayalamCount >= latinCount * 0.3) {
    return { code: 'ml', bcp47: 'ml-IN', label: 'Malayalam', isMixed };
  }
  if (gurmukhiCount > 4 && gurmukhiCount >= latinCount * 0.3) {
    return { code: 'pa', bcp47: 'pa-IN', label: 'Punjabi', isMixed };
  }
  if (cyrillicCount > 4 && cyrillicCount >= latinCount * 0.3) {
    return { code: 'ru', bcp47: 'ru-RU', label: 'Russian', isMixed };
  }

  // 7. European Latin-script languages (French, Spanish, German, Portuguese, Italian vs English)
  const frScore =
    countRegexMatches(sample, FRENCH_MARKERS) + (FRENCH_ACCENTS.test(sample) ? 2 : 0);
  const esScore =
    countRegexMatches(sample, SPANISH_MARKERS) + (SPANISH_ACCENTS.test(sample) ? 2 : 0);
  const deScore =
    countRegexMatches(sample, GERMAN_MARKERS) + (GERMAN_ACCENTS.test(sample) ? 2 : 0);
  const ptScore =
    countRegexMatches(sample, PORTUGUESE_MARKERS) + (PORTUGUESE_ACCENTS.test(sample) ? 2 : 0);
  const itScore = countRegexMatches(sample, ITALIAN_MARKERS);

  const bestEuropean = [
    { code: 'fr' as const, bcp47: 'fr-FR', label: 'French', score: frScore },
    { code: 'es' as const, bcp47: 'es-ES', label: 'Spanish', score: esScore },
    { code: 'de' as const, bcp47: 'de-DE', label: 'German', score: deScore },
    { code: 'pt' as const, bcp47: 'pt-BR', label: 'Portuguese', score: ptScore },
    { code: 'it' as const, bcp47: 'it-IT', label: 'Italian', score: itScore },
  ].sort((a, b) => b.score - a.score)[0];

  if (bestEuropean && bestEuropean.score >= 3) {
    return {
      code: bestEuropean.code,
      bcp47: bestEuropean.bcp47,
      label: bestEuropean.label,
      isMixed,
    };
  }

  return {
    code: 'en',
    bcp47: preferredEnglishBcp47,
    label: 'English',
    isMixed,
  };
}

/**
 * Splits a cleaned response into ordered speech segments preserving paragraph breaks,
 * sentence boundaries, and per-paragraph language switches so long and mixed-language
 * responses are read from start to finish without cutting off.
 */
export function splitTextIntoSpeechSegments(
  cleanedText: string,
  options?: {
    maxCharsPerSegment?: number;
    autoDetectLanguage?: boolean;
    preferredEnglishBcp47?: 'en-US' | 'en-GB';
  }
): SpeechTextSegment[] {
  const maxChars = options?.maxCharsPerSegment ?? 700;
  const autoDetect = options?.autoDetectLanguage ?? true;
  const preferredEn = options?.preferredEnglishBcp47 ?? 'en-US';

  const trimmed = (cleanedText || '').trim();
  if (!trimmed) return [];

  const overallLang = autoDetect
    ? detectResponseSpeechLanguage(trimmed, preferredEn)
    : { code: 'en' as const, bcp47: preferredEn, label: 'English', isMixed: false };

  const paragraphs = trimmed
    .split(/\n{2,}/)
    .map((p) => p.replace(/\n+/g, ' ').trim())
    .filter(Boolean);

  const rawSegments: SpeechTextSegment[] = [];

  for (const paragraph of paragraphs) {
    const paraLang = autoDetect
      ? detectResponseSpeechLanguage(paragraph, preferredEn)
      : overallLang;

    if (paragraph.length <= maxChars) {
      rawSegments.push({
        text: paragraph,
        lang: paraLang.code,
        bcp47: paraLang.bcp47,
        label: paraLang.label,
      });
      continue;
    }

    // Split long paragraph along sentence boundaries (. ! ? । ۔ ؟ 。 ！ ？)
    const sentences = paragraph
      .split(/(?<=[.!?।۔؟。！？])\s*/)
      .map((s) => s.trim())
      .filter(Boolean);

    let buffer = '';
    for (const sentence of sentences) {
      if (sentence.length > maxChars) {
        if (buffer) {
          const bufLang = autoDetect ? detectResponseSpeechLanguage(buffer, preferredEn) : paraLang;
          rawSegments.push({
            text: buffer,
            lang: bufLang.code,
            bcp47: bufLang.bcp47,
            label: bufLang.label,
          });
          buffer = '';
        }
        // Further split extra-long sentence on commas/semicolons/spaces
        const clauses = sentence.split(/(?<=[,;:])\s+/);
        let clauseBuf = '';
        for (const clause of clauses) {
          if ((clauseBuf + ' ' + clause).trim().length <= maxChars) {
            clauseBuf = (clauseBuf + ' ' + clause).trim();
          } else {
            if (clauseBuf) {
              const cLang = autoDetect ? detectResponseSpeechLanguage(clauseBuf, preferredEn) : paraLang;
              rawSegments.push({
                text: clauseBuf,
                lang: cLang.code,
                bcp47: cLang.bcp47,
                label: cLang.label,
              });
            }
            clauseBuf = clause.slice(0, maxChars);
          }
        }
        if (clauseBuf) {
          const cLang = autoDetect ? detectResponseSpeechLanguage(clauseBuf, preferredEn) : paraLang;
          rawSegments.push({
            text: clauseBuf,
            lang: cLang.code,
            bcp47: cLang.bcp47,
            label: cLang.label,
          });
        }
      } else if ((buffer + ' ' + sentence).trim().length <= maxChars) {
        buffer = (buffer + ' ' + sentence).trim();
      } else {
        if (buffer) {
          const bufLang = autoDetect ? detectResponseSpeechLanguage(buffer, preferredEn) : paraLang;
          rawSegments.push({
            text: buffer,
            lang: bufLang.code,
            bcp47: bufLang.bcp47,
            label: bufLang.label,
          });
        }
        buffer = sentence;
      }
    }

    if (buffer) {
      const bufLang = autoDetect ? detectResponseSpeechLanguage(buffer, preferredEn) : paraLang;
      rawSegments.push({
        text: buffer,
        lang: bufLang.code,
        bcp47: bufLang.bcp47,
        label: bufLang.label,
      });
    }
  }

  // Merge adjacent short segments that share the same language up to maxChars so paragraph pauses stay smooth
  const mergedSegments: SpeechTextSegment[] = [];
  for (const seg of rawSegments) {
    const prev = mergedSegments[mergedSegments.length - 1];
    if (
      prev &&
      prev.lang === seg.lang &&
      prev.text.length + seg.text.length + 2 <= maxChars
    ) {
      prev.text = `${prev.text}\n\n${seg.text}`;
    } else {
      mergedSegments.push({ ...seg });
    }
  }

  return mergedSegments;
}
