import { GoogleGenAI, Type } from '@google/genai';
import { NEXGPT_AI_MODEL } from '../ai/modelConfig.ts';
import type { ChatMessagePayload } from '../ai/types.ts';
import {
  clearAllUserMemoriesInFirestore,
  deleteUserMemoryInFirestore,
  findMatchingExistingMemory,
  listUserMemoriesFromFirestore,
  upsertUserMemoryInFirestore,
} from './firestoreMemoryStore.ts';
import { checkMemorySafety, normalizeMemoryKey } from './safetyFilter.ts';
import type {
  MemoryCandidate,
  MemoryCategory,
  MemoryContextResult,
  MemorySuggestion,
  MemoryTurnEvent,
  UserMemoryRecord,
} from './types.ts';
import { VALID_MEMORY_CATEGORIES } from './types.ts';

const MAX_INJECTED_MEMORIES = 18;
const MAX_MEMORY_PROMPT_CHARS = 3400;

interface AnalyzedMemoryAction {
  mode: 'explicit_save' | 'explicit_update' | 'explicit_delete' | 'clear_all' | 'implicit_fact' | 'none';
  candidates: Array<{
    category: MemoryCategory;
    memoryKey: string;
    memoryContent: string;
    importance: number;
  }>;
  deleteTargetIds: string[];
  deleteTopics: string[];
  updateNeedsNewValueTopic?: string;
}

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

// Fast zero-latency regex detectors to skip extra Gemini extraction calls on ordinary questions
const EXPLICIT_SAVE_CUE_RE =
  /\b(?:remember(?:\s+(?:it|this|that|my|me|for))?|save\s+(?:it|this|that|my|in\s+your\s+memory|for\s+future)|keep\s+(?:this|that|it)\s+in\s+(?:your\s+)?memory|store\s+(?:this|that)\s+in\s+memory|add\s+(?:this|that)\s+to\s+(?:my\s+)?memory|memorize|don['’]?t\s+forget)\b/i;

const EXPLICIT_UPDATE_CUE_RE =
  /\b(?:update|change|edit|modify|correct|replace)\s+(?:my\s+)?(?:saved\s+)?(?:personal\s+profile|memory|name|age|career(?:\s+goal)?|goal|school|college|grade|standard|project|preference|preferences|language|skills?|subjects?)\b/i;

const EXPLICIT_DELETE_CUE_RE =
  /\b(?:forget|delete|remove|erase|wipe)\s+(?:my\s+|the\s+|this\s+|that\s+|all\s+)?(?:saved\s+)?(?:memory|memories|information|info|name|age|career(?:\s+goal)?|goal|school|college|grade|project|preference|preferences|language|skills?|fact|what\s+i\s+told\s+you)\b/i;

const CLEAR_ALL_CUE_RE =
  /\b(?:forget\s+everything|clear\s+all\s+(?:my\s+)?(?:personal\s+)?memor(?:y|ies)|delete\s+all\s+(?:my\s+)?(?:personal\s+)?memor(?:y|ies)|wipe\s+(?:all\s+)?(?:my\s+)?memor(?:y|ies)|reset\s+(?:all\s+)?(?:my\s+)?memor(?:y|ies))\b/i;

const IMPLICIT_PERSONAL_FACT_CUE_RE =
  /\b(?:my\s+name\s+is|call\s+me|i\s+am\s+\d{1,2}\s*(?:years?\s*old|yo\b)|i['’]m\s+\d{1,2}\s*(?:years?\s*old|yo\b)|i\s+am\s+learning|i['’]m\s+learning|i\s+am\s+studying|i['’]m\s+studying|my\s+(?:career\s+)?goal\s+is|i\s+want\s+to\s+become|i\s+prefer|my\s+preferred|my\s+current\s+project|i\s+am\s+building|i['’]m\s+building|i\s+study\s+(?:at|in)|my\s+school\s+is|my\s+college\s+is|i\s+am\s+in\s+(?:grade|class|standard))\b/i;

const CONFIRMATION_REPLY_RE =
  /^(?:yes|yeah|yep|yup|sure|ok|okay|please\s+do|go\s+ahead|save\s+it|remember\s+it|yes,?\s*(?:please\s+)?(?:save|remember)\s*(?:it|that|this)?)[.!]?$/i;

function shouldAnalyzeMessageForMemory(
  latestUserText: string,
  previousAssistantText: string
): {
  shouldRun: boolean;
  isExplicitCommand: boolean;
  isConfirmationReply: boolean;
} {
  const trimmed = latestUserText.trim();
  if (!trimmed || trimmed.length > 2400) {
    return { shouldRun: false, isExplicitCommand: false, isConfirmationReply: false };
  }

  const isExplicitCommand =
    EXPLICIT_SAVE_CUE_RE.test(trimmed) ||
    EXPLICIT_UPDATE_CUE_RE.test(trimmed) ||
    EXPLICIT_DELETE_CUE_RE.test(trimmed) ||
    CLEAR_ALL_CUE_RE.test(trimmed);

  if (isExplicitCommand) {
    return { shouldRun: true, isExplicitCommand: true, isConfirmationReply: false };
  }

  // Check if user is confirming a memory suggestion offered in the previous assistant turn
  if (
    CONFIRMATION_REPLY_RE.test(trimmed) &&
    /\b(?:remember|save\s+(?:this|that|it)\s+(?:to|in)\s+(?:your\s+)?memory|personal\s+memory)\b/i.test(
      previousAssistantText
    )
  ) {
    return { shouldRun: true, isExplicitCommand: true, isConfirmationReply: true };
  }

  if (IMPLICIT_PERSONAL_FACT_CUE_RE.test(trimmed)) {
    return { shouldRun: true, isExplicitCommand: false, isConfirmationReply: false };
  }

  return { shouldRun: false, isExplicitCommand: false, isConfirmationReply: false };
}

function cleanExtractedPhrase(raw: string): string {
  return raw
    .replace(/\b(?:remember\s+(?:it|this|that)|save\s+(?:it|this|that)(?:\s+in\s+your\s+memory|\s+for\s+future\s+chats?)?|please|thanks?)\b/gi, '')
    .replace(/^[\s,.:;-]+|[\s,.:;-]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Deterministic fast-path extractor for common personal facts & commands.
 * Guarantees 100% reliability even when the model is busy or in offline unit tests.
 */
export function deterministicAnalyzeMemoryMessage(
  latestUserText: string,
  existingMemories: UserMemoryRecord[],
  recentUserContextText = ''
): AnalyzedMemoryAction {
  const text = latestUserText.trim();

  // 1. Clear ALL memories command
  if (CLEAR_ALL_CUE_RE.test(text)) {
    return {
      mode: 'clear_all',
      candidates: [],
      deleteTargetIds: existingMemories.map((m) => m.memoryId),
      deleteTopics: ['all'],
    };
  }

  // 2. Explicit DELETE / FORGET command
  if (EXPLICIT_DELETE_CUE_RE.test(text)) {
    const deleteTopics: string[] = [];
    const lower = text.toLowerCase();

    if (/\bage\b/.test(lower)) deleteTopics.push('personal.age', 'age');
    if (/\bname\b/.test(lower)) deleteTopics.push('personal.name', 'name');
    if (/\bcareer|goal\b/.test(lower)) deleteTopics.push('career.goal', 'career', 'goal');
    if (/\bproject\b/.test(lower)) deleteTopics.push('projects.current', 'project');
    if (/\bpreference|short\s+answer|response\s+length|style\b/.test(lower)) {
      deleteTopics.push('preferences.response_length', 'preferences', 'short answers');
    }
    if (/\bpython|programming|skill|learning\b/.test(lower)) {
      deleteTopics.push('skills', 'python', 'learning');
    }
    if (/\bschool|college|grade|education|subject\b/.test(lower)) {
      deleteTopics.push('education', 'school', 'college');
    }
    if (/\blanguage\b/.test(lower)) {
      deleteTopics.push('preferences.language', 'language');
    }

    // Fallback: extract words after forget/delete/remove
    const afterForget = lower.match(/\b(?:forget|delete|remove|erase)\s+(?:my\s+|the\s+|saved\s+)?(.{2,80})/);
    if (afterForget?.[1]) {
      const cleanedTopic = afterForget[1]
        .replace(/\b(?:from\s+(?:my\s+)?memory|please|info|information|saved)\b/g, '')
        .replace(/[?.!]+$/g, '')
        .trim();
      if (cleanedTopic && !['this', 'that', 'it'].includes(cleanedTopic)) {
        deleteTopics.push(cleanedTopic);
      }
    }

    const matchedIds = matchMemoriesToDelete(existingMemories, deleteTopics, recentUserContextText);
    return {
      mode: 'explicit_delete',
      candidates: [],
      deleteTargetIds: matchedIds,
      deleteTopics,
    };
  }

  // 3. Extract factual statements from the message (or prior user message if command is "Remember this")
  const isExplicitSave = EXPLICIT_SAVE_CUE_RE.test(text);
  const isExplicitUpdate = EXPLICIT_UPDATE_CUE_RE.test(text);

  // If the user only said "Remember this" / "Save this in your memory" referencing the previous user message
  const isReferenceOnly =
    /^(?:please\s+)?(?:remember|save)\s+(?:this|that|it)(?:\s+(?:in\s+your\s+memory|for\s+future\s+chats?))?[.!]?$/i.test(
      text
    ) || CONFIRMATION_REPLY_RE.test(text);

  const extractionSource =
    isReferenceOnly && recentUserContextText.trim() ? recentUserContextText.trim() : text;

  const candidates: AnalyzedMemoryAction['candidates'] = [];

  // Name
  const nameMatch = extractionSource.match(
    /\b(?:my\s+name\s+is|call\s+me|update\s+my\s+name\s+to|change\s+my\s+name\s+to)\s+([A-Za-z\u0900-\u097f\u0600-\u06ff][A-Za-z\u0900-\u097f\u0600-\u06ff\s'.-]{1,50}?)(?=[.!?,;\n]|\s+(?:and|remember|save|please|i\s+am|i'm)\b|$)/i
  );
  if (nameMatch?.[1]) {
    const cleanName = cleanExtractedPhrase(nameMatch[1]);
    if (cleanName.length >= 2) {
      candidates.push({
        category: 'Personal',
        memoryKey: 'personal.name',
        memoryContent: `Name is ${cleanName}`,
        importance: 5,
      });
    }
  }

  // Age
  const ageMatch = extractionSource.match(
    /\b(?:i\s+am|i['’]m|my\s+age\s+is|update\s+my\s+(?:saved\s+)?age\s+to|change\s+my\s+(?:saved\s+)?age\s+to)\s+(\d{1,2})(?:\s*(?:years?\s*old|yo\b|y\/o\b))?/i
  );
  if (ageMatch?.[1]) {
    const ageNum = Number.parseInt(ageMatch[1], 10);
    if (ageNum >= 5 && ageNum <= 110) {
      candidates.push({
        category: 'Personal',
        memoryKey: 'personal.age',
        memoryContent: `Age is ${ageNum} years old`,
        importance: 4,
      });
    }
  }

  // Career Goal
  const careerMatch = extractionSource.match(
    /\b(?:my\s+(?:saved\s+)?(?:career\s+)?goal\s+is\s+(?:to\s+)?|i\s+want\s+to\s+become\s+|update\s+my\s+(?:saved\s+)?(?:career\s+)?goal\s+to\s+|change\s+my\s+(?:saved\s+)?(?:career\s+)?goal\s+to\s+)([^.!?\n]{3,140})/i
  );
  if (careerMatch?.[1]) {
    const cleanGoal = cleanExtractedPhrase(careerMatch[1]);
    if (cleanGoal.length >= 3) {
      const normalized = /^become\b/i.test(cleanGoal) ? `to ${cleanGoal}` : cleanGoal;
      candidates.push({
        category: 'Career',
        memoryKey: 'career.goal',
        memoryContent: `Career goal is ${normalized}`,
        importance: 4,
      });
    }
  }

  // Skills / Programming Language being learned
  const learningMatch = extractionSource.match(
    /\b(?:i\s+am\s+learning|i['’]m\s+learning|remember\s+that\s+i\s+am\s+learning|remember\s+that\s+i['’]m\s+learning)\s+([^.!?\n]{2,100}?)(?=\s+and\s+(?:want\s+to|my\s+goal)|[.!?\n]|$)/i
  );
  if (learningMatch?.[1]) {
    const cleanSkill = cleanExtractedPhrase(learningMatch[1]);
    if (cleanSkill.length >= 2) {
      const slug = cleanSkill
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 40);
      candidates.push({
        category: 'Skills',
        memoryKey: `skills.learning_${slug || 'general'}`,
        memoryContent: `Currently learning ${cleanSkill}`,
        importance: 4,
      });
    }
  }

  // Current Project
  const projectMatch = extractionSource.match(
    /\b(?:my\s+current\s+project\s+is|i\s+am\s+(?:building|working\s+on)\s+(?:a\s+project\s+called\s+)?|i['’]m\s+(?:building|working\s+on)\s+)([^.!?\n]{2,120})/i
  );
  if (projectMatch?.[1]) {
    const cleanProject = cleanExtractedPhrase(projectMatch[1]);
    if (cleanProject.length >= 2) {
      candidates.push({
        category: 'Projects',
        memoryKey: 'projects.current',
        memoryContent: `Current project is ${cleanProject}`,
        importance: 4,
      });
    }
  }

  // Response length / Explanation style Preferences
  const prefMatch = extractionSource.match(
    /\b(?:i\s+prefer|my\s+preferred\s+(?:style|response\s+length|language)\s+is|always\s+give\s+me)\s+([^.!?\n]{3,140})/i
  );
  if (prefMatch?.[1]) {
    const cleanPref = cleanExtractedPhrase(prefMatch[1]);
    if (cleanPref.length >= 3) {
      const isLengthPref = /\b(?:short|brief|concise|detailed|long|in-depth|simple|bullet)\b/i.test(
        cleanPref
      );
      const isLangPref = /\b(?:english|hindi|urdu|marathi|arabic|spanish|french|python|javascript|typescript|java|c\+\+)\b/i.test(
        cleanPref
      );
      const key = isLengthPref
        ? 'preferences.response_style'
        : isLangPref
        ? 'preferences.language'
        : normalizeMemoryKey(`preferences.${cleanPref.slice(0, 32)}`, 'Preferences');
      candidates.push({
        category: 'Preferences',
        memoryKey: key,
        memoryContent: `Prefers ${cleanPref}`,
        importance: 5,
      });
    }
  }

  // Education (school / college / grade / subjects)
  const eduMatch = extractionSource.match(
    /\b(?:i\s+am\s+in\s+(?:grade|class|standard)\s+[^.!?\n]{1,40}|i['’]m\s+in\s+(?:grade|class|standard)\s+[^.!?\n]{1,40}|my\s+(?:school|college)\s+is\s+[^.!?\n]{2,80}|i\s+study\s+(?:at|in)\s+[^.!?\n]{2,80})/i
  );
  if (eduMatch?.[0]) {
    const cleanEdu = cleanExtractedPhrase(eduMatch[0]);
    if (cleanEdu.length >= 4) {
      const key = /\b(?:grade|class|standard)\b/i.test(cleanEdu)
        ? 'education.grade'
        : 'education.institution';
      candidates.push({
        category: 'Education',
        memoryKey: key,
        memoryContent: cleanEdu.replace(/^i['’]?m\b/i, 'In').replace(/^i\s+am\b/i, 'In'),
        importance: 4,
      });
    }
  }

  // Check for "Update my saved career goal." with NO new value provided yet
  if (isExplicitUpdate && candidates.length === 0) {
    const topicMatch = text.match(
      /\b(?:update|change|edit|modify)\s+(?:my\s+)?(?:saved\s+)?([a-zA-Z\s]{2,40}?)(?:\s+in\s+memory)?[.!?]*$/i
    );
    return {
      mode: 'explicit_update',
      candidates: [],
      deleteTargetIds: [],
      deleteTopics: [],
      updateNeedsNewValueTopic: topicMatch?.[1]?.trim() || 'saved memory',
    };
  }

  // If explicit save was requested ("Remember that I love dark mode") but regex didn't match a specific slot,
  // capture the cleaned statement directly
  if ((isExplicitSave || isExplicitUpdate) && candidates.length === 0) {
    const explicitBody = extractionSource
      .replace(
        /^(?:please\s+)?(?:remember(?:\s+that)?|save(?:\s+this(?:\s+in\s+your\s+memory)?)?(?:\s*:\s*|\s+that\s+)?|keep\s+in\s+memory(?:\s+that)?)\s*/i,
        ''
      )
      .trim();
    const cleaned = cleanExtractedPhrase(explicitBody);
    if (cleaned.length >= 4 && !/^(?:it|this|that|my\s+name|my\s+age|my\s+goal)$/i.test(cleaned)) {
      candidates.push({
        category: inferCategoryFromText(cleaned),
        memoryKey: normalizeMemoryKey(`other.${cleaned.slice(0, 36)}`, 'Other'),
        memoryContent: cleaned,
        importance: 3,
      });
    }
  }

  if (candidates.length === 0) {
    return {
      mode: 'none',
      candidates: [],
      deleteTargetIds: [],
      deleteTopics: [],
    };
  }

  return {
    mode: isExplicitUpdate ? 'explicit_update' : isExplicitSave ? 'explicit_save' : 'implicit_fact',
    candidates,
    deleteTargetIds: [],
    deleteTopics: [],
  };
}

function inferCategoryFromText(text: string): MemoryCategory {
  const lower = text.toLowerCase();
  if (/\b(?:prefer|short|concise|detailed|style|tone|dark\s*mode|light\s*mode|language)\b/.test(lower)) {
    return 'Preferences';
  }
  if (/\b(?:project|building|app|website|nexgpt|repo|startup)\b/.test(lower)) {
    return 'Projects';
  }
  if (/\b(?:career|engineer|developer|doctor|job|goal|profession|aspir)\b/.test(lower)) {
    return 'Career';
  }
  if (/\b(?:python|javascript|typescript|java|c\+\+|react|firebase|coding|programming|learning|skill)\b/.test(lower)) {
    return 'Skills';
  }
  if (/\b(?:school|college|university|grade|standard|class|exam|subject|study|studying)\b/.test(lower)) {
    return 'Education';
  }
  if (/\b(?:name|age|years?\s*old|birthday|from|hobby|hobbies)\b/.test(lower)) {
    return 'Personal';
  }
  return 'Other';
}

function matchMemoriesToDelete(
  existingMemories: UserMemoryRecord[],
  topics: string[],
  fallbackContext = ''
): string[] {
  const active = existingMemories.filter((m) => m.status === 'active');
  if (active.length === 0) return [];

  const matched = new Set<string>();
  const normalizedTopics = topics
    .map((t) => t.toLowerCase().trim())
    .filter((t) => t.length >= 2);

  for (const topic of normalizedTopics) {
    for (const mem of active) {
      const keyLower = mem.memoryKey.toLowerCase();
      const catLower = mem.category.toLowerCase();
      const contentLower = mem.memoryContent.toLowerCase();

      if (
        keyLower === topic ||
        keyLower.includes(topic) ||
        catLower === topic ||
        contentLower.includes(topic)
      ) {
        matched.add(mem.memoryId);
      }
    }
  }

  // If user said "Forget this information" referencing the immediately preceding context
  if (matched.size === 0 && fallbackContext.trim()) {
    const words = fallbackContext
      .toLowerCase()
      .replace(/[^a-z0-9\s]+/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3);
    for (const mem of active) {
      const contentLower = mem.memoryContent.toLowerCase();
      const overlap = words.filter((w) => contentLower.includes(w)).length;
      if (overlap >= 2) {
        matched.add(mem.memoryId);
      }
    }
  }

  return Array.from(matched);
}

/**
 * Uses Gemini structured JSON extraction (`gemini-3.5-flash-lite`) to accurately handle
 * multilingual, multi-fact, or nuanced natural-language memory commands & updates.
 */
async function analyzeWithGeminiStructured(params: {
  latestUserText: string;
  recentHistory: ChatMessagePayload[];
  existingMemories: UserMemoryRecord[];
  signal?: AbortSignal;
}): Promise<AnalyzedMemoryAction | null> {
  const ai = getGeminiClient();
  if (!ai) return null;

  const existingSummary =
    params.existingMemories.length > 0
      ? params.existingMemories
          .slice(0, 60)
          .map(
            (m) =>
              `- id="${m.memoryId}" | key="${m.memoryKey}" | category="${m.category}" | content="${m.memoryContent}"`
          )
          .join('\n')
      : '(none)';

  const recentSnippet = params.recentHistory
    .slice(-4)
    .map((m) => `${m.role.toUpperCase()}: ${m.content.slice(0, 350)}`)
    .join('\n');

  const prompt = [
    'Analyze the latest user message for personal memory actions in NexGPT AI.',
    '',
    'EXISTING SAVED MEMORIES FOR THIS USER:',
    existingSummary,
    '',
    'RECENT CONVERSATION CONTEXT:',
    recentSnippet,
    '',
    `LATEST USER MESSAGE:\n${params.latestUserText}`,
    '',
    'RULES:',
    '1. Classify `mode` as one of:',
    '   - "explicit_save": User explicitly asks to remember/save personal info (or confirms a previous save prompt).',
    '   - "explicit_update": User asks to update/change/correct previously saved personal info.',
    '   - "explicit_delete": User asks to forget/delete specific saved memory(ies). Return matching `deleteTargetIds` from EXISTING SAVED MEMORIES.',
    '   - "clear_all": User explicitly asks to forget/clear ALL saved memories.',
    '   - "implicit_fact": User shares a useful, durable personal fact (name, age, education, career goal, technical skills, current project, response/style preference) WITHOUT explicitly saying remember/save.',
    '   - "none": Ordinary question, temporary detail, or no durable personal fact.',
    '2. NEVER extract passwords, API keys, tokens, OTPs, financial numbers, home street addresses, or secrets.',
    '3. Keep each `memoryContent` concise, factual, self-contained, and faithful to the user\'s original meaning (e.g., "Name is Mohammed Farhan", "Age is 15 years old", "Goal is to become an AI software engineer", "Prefers short, concise answers").',
    '4. Reuse the exact semantic `memoryKey` from EXISTING SAVED MEMORIES when updating an existing fact (standard keys: personal.name, personal.age, education.school, education.grade, career.goal, projects.current, preferences.response_style, preferences.language, skills.learning_<topic>).',
    '5. If the user asks to update a memory (e.g. "Update my saved career goal") WITHOUT stating the new value yet, leave `candidates` empty and set `updateNeedsNewValueTopic` (e.g. "career goal").',
  ].join('\n');

  try {
    const response = await ai.models.generateContent({
      model: NEXGPT_AI_MODEL,
      contents: prompt,
      config: {
        maxOutputTokens: 700,
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            mode: {
              type: Type.STRING,
              description:
                'One of explicit_save, explicit_update, explicit_delete, clear_all, implicit_fact, none',
            },
            candidates: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  category: { type: Type.STRING },
                  memoryKey: { type: Type.STRING },
                  memoryContent: { type: Type.STRING },
                  importance: { type: Type.INTEGER },
                },
                required: ['category', 'memoryKey', 'memoryContent', 'importance'],
              },
            },
            deleteTargetIds: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            deleteTopics: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            updateNeedsNewValueTopic: {
              type: Type.STRING,
            },
          },
          required: ['mode', 'candidates', 'deleteTargetIds', 'deleteTopics'],
        },
      },
    });

    if (params.signal?.aborted) return null;
    const raw = (response.text ?? '').trim();
    if (!raw) return null;

    const parsed = JSON.parse(raw) as {
      mode?: string;
      candidates?: Array<{
        category?: string;
        memoryKey?: string;
        memoryContent?: string;
        importance?: number;
      }>;
      deleteTargetIds?: string[];
      deleteTopics?: string[];
      updateNeedsNewValueTopic?: string;
    };

    const allowedModes = new Set([
      'explicit_save',
      'explicit_update',
      'explicit_delete',
      'clear_all',
      'implicit_fact',
      'none',
    ]);
    const mode = allowedModes.has(parsed.mode || '')
      ? (parsed.mode as AnalyzedMemoryAction['mode'])
      : 'none';

    const validIdSet = new Set(params.existingMemories.map((m) => m.memoryId));
    const deleteTargetIds = Array.isArray(parsed.deleteTargetIds)
      ? parsed.deleteTargetIds.filter((id) => typeof id === 'string' && validIdSet.has(id))
      : [];

    const candidates: AnalyzedMemoryAction['candidates'] = Array.isArray(parsed.candidates)
      ? parsed.candidates
          .filter(
            (c) =>
              c &&
              typeof c.memoryContent === 'string' &&
              c.memoryContent.trim().length >= 2
          )
          .slice(0, 6)
          .map((c) => {
            const cat = (VALID_MEMORY_CATEGORIES as readonly string[]).includes(c.category || '')
              ? (c.category as MemoryCategory)
              : inferCategoryFromText(c.memoryContent || '');
            return {
              category: cat,
              memoryKey: normalizeMemoryKey(c.memoryKey || '', cat),
              memoryContent: c.memoryContent!.trim().slice(0, 600),
              importance: Math.min(5, Math.max(1, Math.round(Number(c.importance) || 3))),
            };
          })
      : [];

    return {
      mode,
      candidates,
      deleteTargetIds,
      deleteTopics: Array.isArray(parsed.deleteTopics)
        ? parsed.deleteTopics.filter((t): t is string => typeof t === 'string')
        : [],
      updateNeedsNewValueTopic:
        typeof parsed.updateNeedsNewValueTopic === 'string' &&
        parsed.updateNeedsNewValueTopic.trim()
          ? parsed.updateNeedsNewValueTopic.trim()
          : undefined,
    };
  } catch {
    return null;
  }
}

const QUERY_CATEGORY_BOOSTS: Array<{
  regex: RegExp;
  categories: MemoryCategory[];
  keyPrefixes: string[];
}> = [
  {
    regex: /\b(?:my\s+name|who\s+am\s+i|call\s+me|what\s+is\s+my\s+name)\b/i,
    categories: ['Personal'],
    keyPrefixes: ['personal.name'],
  },
  {
    regex: /\b(?:how\s+old|my\s+age|age)\b/i,
    categories: ['Personal'],
    keyPrefixes: ['personal.age'],
  },
  {
    regex: /\b(?:career|goal|job|future|profession|engineer|developer|become|aspir)\b/i,
    categories: ['Career', 'Skills', 'Education'],
    keyPrefixes: ['career.', 'skills.'],
  },
  {
    regex: /\b(?:school|college|grade|standard|class|study|studying|subject|exam|homework|timetable)\b/i,
    categories: ['Education', 'Preferences'],
    keyPrefixes: ['education.'],
  },
  {
    regex: /\b(?:project|nexgpt|app|building|codebase|stack|tech|github)\b/i,
    categories: ['Projects', 'Skills', 'Preferences'],
    keyPrefixes: ['projects.', 'skills.'],
  },
  {
    regex: /\b(?:python|javascript|typescript|java|c\+\+|code|coding|programming|learn|learning|skill)\b/i,
    categories: ['Skills', 'Career', 'Projects', 'Preferences'],
    keyPrefixes: ['skills.', 'career.', 'projects.'],
  },
  {
    regex: /\b(?:prefer|preference|style|short|brief|language|remember|about\s+me|what\s+do\s+you\s+know)\b/i,
    categories: ['Personal', 'Preferences', 'Career', 'Education', 'Skills', 'Projects', 'Other'],
    keyPrefixes: ['personal.', 'preferences.', 'career.', 'projects.'],
  },
];

/**
 * Efficient context-aware retrieval: selects the most relevant active memories
 * for the current user message instead of dumping an unbounded memory table.
 * Core identity (name) and communication preferences (e.g. "prefers short answers")
 * always get priority so every chat naturally respects them.
 */
export function selectRelevantMemoriesForPrompt(
  memories: UserMemoryRecord[],
  latestUserMessage: string,
  maxItems = MAX_INJECTED_MEMORIES
): UserMemoryRecord[] {
  const active = memories.filter((m) => m.status === 'active');
  if (active.length === 0) return [];

  const queryLower = latestUserMessage.toLowerCase();
  const queryWords = new Set(
    queryLower
      .replace(/[^a-z0-9\u0900-\u097f\u0600-\u06ff]+/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 2)
  );

  // If user asks broadly "what do you know about me" / "show my memories", return top entries
  const isBroadRecallQuery = /\b(?:what\s+do\s+you\s+(?:know|remember)\s+about\s+me|my\s+memor(?:y|ies)|my\s+profile|about\s+me)\b/i.test(
    queryLower
  );

  const scored = active.map((mem) => {
    let score = mem.importance * 3; // Base importance (3..15)

    // Always prioritize core identity & response-style preferences across EVERY conversation
    if (mem.memoryKey === 'personal.name') score += 25;
    if (mem.category === 'Preferences') score += 22;
    if (isBroadRecallQuery) score += 12;

    // Category / topic query boosts
    for (const boost of QUERY_CATEGORY_BOOSTS) {
      if (boost.regex.test(queryLower)) {
        if (boost.categories.includes(mem.category)) score += 14;
        if (boost.keyPrefixes.some((p) => mem.memoryKey.startsWith(p))) score += 24;
      }
    }

    // Lexical overlap with user's query
    const memLower = `${mem.category} ${mem.memoryKey} ${mem.memoryContent}`.toLowerCase();
    let hits = 0;
    for (const w of queryWords) {
      if (memLower.includes(w)) hits += 1;
    }
    score += Math.min(24, hits * 6);

    // Slight recency tie-breaker (newer updates win when tied)
    const ageDays = Math.max(0, (Date.now() - mem.updatedAt) / (1000 * 60 * 60 * 24));
    score += Math.max(0, 3 - ageDays * 0.05);

    return { mem, score };
  });

  scored.sort((a, b) => b.score - a.score || b.mem.updatedAt - a.mem.updatedAt);

  const selected: UserMemoryRecord[] = [];
  let charBudget = 0;
  for (const { mem } of scored) {
    if (selected.length >= maxItems) break;
    const entryLen = mem.memoryContent.length + mem.category.length + 32;
    if (charBudget + entryLen > MAX_MEMORY_PROMPT_CHARS && selected.length >= 6) {
      break;
    }
    selected.push(mem);
    charBudget += entryLen;
  }

  return selected;
}

/**
 * Formats retrieved memories + any memory mutation performed this turn into
 * a crisp system-instruction block for Gemini.
 */
export function buildMemoryContextPromptBlock(params: {
  memoryEnabled: boolean;
  selectedMemories: UserMemoryRecord[];
  event: MemoryTurnEvent | null;
  updateNeedsNewValueTopic?: string;
  isIncognito?: boolean;
}): string {
  const lines: string[] = [];
  lines.push('=== AUTHENTICATED USER PERSONAL MEMORY CONTEXT ===');

  if (!params.memoryEnabled) {
    lines.push(
      'Personal memory is currently DISABLED by this user in Settings. Do NOT claim to save new memories; if the user explicitly asks you to remember something, politely let them know that Personal Memory is currently disabled in Settings > Memory and they can re-enable it anytime.'
    );
    return lines.join('\n');
  }

  if (params.isIncognito) {
    lines.push(
      'This is a temporary Incognito Chat. You may use existing saved memories to personalize your response, but new details from this Incognito session are NOT automatically saved unless the user saves them outside Incognito or in Settings > Memory.'
    );
  }

  if (params.selectedMemories.length > 0) {
    lines.push(
      'Verified saved memories belonging ONLY to this currently authenticated user (prefer latest confirmed values):'
    );
    for (const mem of params.selectedMemories) {
      const updatedDate = new Date(mem.updatedAt).toISOString().slice(0, 10);
      lines.push(`- [${mem.category}] ${mem.memoryContent} (updated ${updatedDate})`);
    }
  } else {
    lines.push(
      'No personal memories are currently saved for this user. If the user asks about personal details not present in this conversation, clearly state that you do not have that information saved in memory.'
    );
  }

  // Inform Gemini truthfully about memory operations already executed on this turn
  const ev = params.event;
  if (ev) {
    const actionNotes: string[] = [];
    if (ev.saved.length > 0) {
      actionNotes.push(
        `SAVED TO PERSISTENT MEMORY THIS TURN: ${ev.saved
          .map((s) => `"${s.memoryContent}" [${s.category}]`)
          .join('; ')}. Confirm briefly and naturally that you will remember this for future conversations.`
      );
    }
    if (ev.updated.length > 0) {
      actionNotes.push(
        `UPDATED IN PERSISTENT MEMORY THIS TURN: ${ev.updated
          .map((u) =>
            u.previousContent
              ? `"${u.previousContent}" -> "${u.memoryContent}" [${u.category}]`
              : `"${u.memoryContent}" [${u.category}]`
          )
          .join('; ')}. Confirm briefly that their saved memory has been updated.`
      );
    }
    if (ev.deleted.length > 0) {
      actionNotes.push(
        `DELETED FROM PERSISTENT MEMORY THIS TURN: ${ev.deleted
          .map((d) => `"${d.memoryContent}"`)
          .join('; ')}. Confirm clearly that this information has been forgotten and removed from future chats.`
      );
    }
    if (ev.clearedAll) {
      actionNotes.push(
        'ALL PERSONAL MEMORIES CLEARED THIS TURN. Confirm clearly that all saved personal memories have been permanently deleted (while their chat history remains untouched).'
      );
    }
    if (ev.blockedForSafety.length > 0) {
      actionNotes.push(
        `BLOCKED FOR SECURITY/PRIVACY: ${ev.blockedForSafety.join(' ')}. Explain briefly that you cannot store sensitive credentials, passwords, API keys, tokens, or private contact details in long-term memory.`
      );
    }
    if (ev.suggestions.length > 0) {
      actionNotes.push(
        `DETECTED HELPFUL PERSONAL FACT (NOT YET SAVED — AWAITING USER CONFIRMATION): ${ev.suggestions
          .map((s) => `"${s.memoryContent}"`)
          .join('; ')}. Answer the user naturally, and optionally add a brief one-line offer asking if they would like you to save this to their personal memory for future chats.`
      );
    }
    if (actionNotes.length > 0) {
      lines.push('');
      lines.push('MEMORY ACTIONS EXECUTED FOR THIS TURN:');
      lines.push(...actionNotes);
    }
  }

  if (params.updateNeedsNewValueTopic) {
    lines.push('');
    lines.push(
      `The user requested to update their saved "${params.updateNeedsNewValueTopic}" without specifying the new value yet. Show what is currently saved (if any) and ask them what they would like to update it to.`
    );
  }

  lines.push(
    'IMPORTANT: Apply any saved Preferences (for example, preferring short/concise answers, specific explanation style, or language) automatically to your response.'
  );
  lines.push('=== END PERSONAL MEMORY CONTEXT ===');

  return lines.join('\n');
}

/**
 * End-to-end per-turn memory orchestration executed on the backend BEFORE calling Gemini:
 * 1. Verifies user memory setting & loads user-isolated memories from Cloud Firestore.
 * 2. Detects explicit save/update/delete/clear commands or implicit personal facts.
 * 3. Applies strict secret/privacy safety filter.
 * 4. Persists approved changes immediately to Cloud Firestore (`users/{uid}/memories/{id}`).
 * 5. Retrieves relevant memories and builds the Gemini system-instruction context block.
 */
export async function processTurnMemoryAndBuildContext(params: {
  uid: string;
  idToken: string;
  conversationId: string;
  messages: ChatMessagePayload[];
  isIncognito?: boolean;
  signal?: AbortSignal;
}): Promise<MemoryContextResult> {
  const { uid, idToken, conversationId, messages, isIncognito = false, signal } = params;

  // Find latest user message and recent prior messages
  let latestUserIdx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user' && messages[i].content.trim()) {
      latestUserIdx = i;
      break;
    }
  }
  const latestUserText = latestUserIdx >= 0 ? messages[latestUserIdx].content.trim() : '';

  let previousAssistantText = '';
  let previousUserText = '';
  for (let i = latestUserIdx - 1; i >= 0; i--) {
    if (!previousAssistantText && messages[i].role === 'assistant') {
      previousAssistantText = messages[i].content.trim();
    } else if (!previousUserText && messages[i].role === 'user') {
      previousUserText = messages[i].content.trim();
    }
    if (previousAssistantText && previousUserText) break;
  }

  let memories: UserMemoryRecord[] = [];
  let memoryEnabled = true;

  try {
    const loaded = await listUserMemoriesFromFirestore(uid, idToken);
    memories = loaded.memories;
    memoryEnabled = loaded.memoryEnabled;
  } catch {
    // Graceful degradation: never break chat generation if memory store is momentarily unreachable
    return {
      memoryEnabled: true,
      selectedMemories: [],
      promptBlock: '',
      event: null,
    };
  }

  if (!memoryEnabled) {
    return {
      memoryEnabled: false,
      selectedMemories: [],
      promptBlock: buildMemoryContextPromptBlock({
        memoryEnabled: false,
        selectedMemories: [],
        event: null,
        isIncognito,
      }),
      event: null,
    };
  }

  const event: MemoryTurnEvent = {
    saved: [],
    updated: [],
    deleted: [],
    clearedAll: false,
    blockedForSafety: [],
    suggestions: [],
    memoryEnabled: true,
  };

  let updateNeedsNewValueTopic: string | undefined;

  const trigger = shouldAnalyzeMessageForMemory(latestUserText, previousAssistantText);
  if (trigger.shouldRun && !isIncognito) {
    // Run fast deterministic analysis + Gemini structured analysis for high accuracy
    const deterministic = deterministicAnalyzeMemoryMessage(
      latestUserText,
      memories,
      previousUserText
    );
    const geminiAnalysis = await analyzeWithGeminiStructured({
      latestUserText,
      recentHistory: messages,
      existingMemories: memories,
      signal,
    });

    // Prefer Gemini structured output when available & non-empty, merging deterministic fallback guarantees
    const effective: AnalyzedMemoryAction =
      geminiAnalysis && geminiAnalysis.mode !== 'none' ? geminiAnalysis : deterministic;

    // Ensure explicit delete / clear_all detected deterministically is never missed
    if (deterministic.mode === 'clear_all' && effective.mode !== 'clear_all') {
      effective.mode = 'clear_all';
    } else if (
      deterministic.mode === 'explicit_delete' &&
      effective.mode === 'explicit_delete' &&
      effective.deleteTargetIds.length === 0 &&
      deterministic.deleteTargetIds.length > 0
    ) {
      effective.deleteTargetIds = deterministic.deleteTargetIds;
    }

    updateNeedsNewValueTopic =
      effective.updateNeedsNewValueTopic || deterministic.updateNeedsNewValueTopic;

    const sourceConvId =
      conversationId && conversationId !== 'active' ? conversationId : '';

    if (effective.mode === 'clear_all') {
      try {
        await clearAllUserMemoriesInFirestore(uid, idToken);
        memories = [];
        event.clearedAll = true;
      } catch {
        // Non-fatal
      }
    } else if (effective.mode === 'explicit_delete') {
      const targetIds =
        effective.deleteTargetIds.length > 0
          ? effective.deleteTargetIds
          : matchMemoriesToDelete(memories, effective.deleteTopics, previousUserText);

      for (const targetId of targetIds) {
        const targetMem = memories.find((m) => m.memoryId === targetId);
        if (!targetMem) continue;
        try {
          const removed = await deleteUserMemoryInFirestore(uid, idToken, targetId);
          if (removed) {
            event.deleted.push({
              memoryId: targetMem.memoryId,
              category: targetMem.category,
              memoryContent: targetMem.memoryContent,
            });
            memories = memories.filter((m) => m.memoryId !== targetId);
          }
        } catch {
          // Continue attempting remaining deletes
        }
      }
    } else if (
      effective.mode === 'explicit_save' ||
      effective.mode === 'explicit_update' ||
      trigger.isConfirmationReply
    ) {
      const candidatesToPersist =
        effective.candidates.length > 0 ? effective.candidates : deterministic.candidates;

      for (const cand of candidatesToPersist) {
        const safety = checkMemorySafety(cand.memoryContent, {
          memoryKey: cand.memoryKey,
          category: cand.category,
        });
        if (!safety.allowed) {
          event.blockedForSafety.push(
            safety.reason || 'Sensitive information cannot be saved to memory.'
          );
          continue;
        }

        const candidatePayload: MemoryCandidate = {
          category: cand.category,
          memoryKey: cand.memoryKey,
          memoryContent: safety.sanitizedContent,
          importance: cand.importance,
          sourceConversationId: sourceConvId,
        };

        try {
          const res = await upsertUserMemoryInFirestore(
            uid,
            idToken,
            candidatePayload,
            memories
          );
          if (res.action === 'created') {
            memories = [res.memory, ...memories];
            event.saved.push({
              memoryId: res.memory.memoryId,
              category: res.memory.category,
              memoryContent: res.memory.memoryContent,
            });
          } else if (res.action === 'updated') {
            memories = memories.map((m) =>
              m.memoryId === res.memory.memoryId ? res.memory : m
            );
            event.updated.push({
              memoryId: res.memory.memoryId,
              category: res.memory.category,
              memoryContent: res.memory.memoryContent,
              previousContent: res.previousContent,
            });
          }
        } catch {
          // Non-fatal
        }
      }
    } else if (effective.mode === 'implicit_fact') {
      // Automatic Saving Policy (Part B.5):
      // For personal info NOT explicitly commanded with "remember/save", ask for user confirmation
      // before persisting to long-term memory (especially protecting minors & sensitive details).
      const candidatesToSuggest =
        effective.candidates.length > 0 ? effective.candidates : deterministic.candidates;

      for (const cand of candidatesToSuggest) {
        const safety = checkMemorySafety(cand.memoryContent, {
          memoryKey: cand.memoryKey,
          category: cand.category,
        });
        if (!safety.allowed) {
          continue;
        }

        const existingMatch = findMatchingExistingMemory(memories, {
          memoryKey: cand.memoryKey,
          category: cand.category,
          memoryContent: safety.sanitizedContent,
        });
        if (
          existingMatch &&
          existingMatch.memoryContent.toLowerCase().trim() ===
            safety.sanitizedContent.toLowerCase().trim()
        ) {
          continue; // Already remembered identically
        }

        const suggestion: MemorySuggestion = {
          category: cand.category,
          memoryKey: normalizeMemoryKey(cand.memoryKey, cand.category),
          memoryContent: safety.sanitizedContent,
          importance: cand.importance,
          reason: existingMatch
            ? `Update existing saved memory ("${existingMatch.memoryContent}")`
            : 'Useful personal detail for future chats',
        };
        event.suggestions.push(suggestion);
      }
    }
  }

  const selectedMemories = selectRelevantMemoriesForPrompt(memories, latestUserText);
  const hasEvent =
    event.saved.length > 0 ||
    event.updated.length > 0 ||
    event.deleted.length > 0 ||
    event.clearedAll ||
    event.blockedForSafety.length > 0 ||
    event.suggestions.length > 0;

  const promptBlock = buildMemoryContextPromptBlock({
    memoryEnabled: true,
    selectedMemories,
    event: hasEvent ? event : null,
    updateNeedsNewValueTopic,
    isIncognito,
  });

  return {
    memoryEnabled: true,
    selectedMemories,
    promptBlock,
    event: hasEvent ? event : null,
  };
}
