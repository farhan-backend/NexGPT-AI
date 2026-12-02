import { useEffect, useState } from 'react';
import type { TTSModelVoiceMap, TTSVoiceId, UserSettings } from '../types/chat';
import {
  cleanMarkdownAndMathForSpeech,
  detectResponseSpeechLanguage,
  splitTextIntoSpeechSegments,
} from '../utils/ttsTextProcessor';
import type { SpeechTextSegment, SupportedSpeechLanguageCode } from '../utils/ttsTextProcessor';
import { synthesizeSpeechAudio } from './aiService';

export const KORE_VOICE_STYLE_INSTRUCTION =
  'Speak in a natural, enthusiastic, bright young-adult female voice. Maintain a clear medium pitch, friendly conversational delivery, natural pauses, smooth pronunciation and expressive intonation. Avoid robotic delivery, excessive excitement or unnatural pacing.';

export const GEMINI_TTS_MODEL_ID = 'gemini-3.8-flash-tts';

export interface NexGPTVoiceProfile {
  id: TTSVoiceId;
  name: string;
  geminiVoiceName: 'Kore' | 'Puck' | 'Charon' | 'Fenrir' | 'Zephyr';
  tagline: string;
  description: string;
  accentLabel: string;
  preferredEnglishBcp47: 'en-US' | 'en-GB';
  defaultPitchOffset: number;
  stylePrompt: string;
  browserVoiceHints: string[];
}

export interface NexGPTModelProfile {
  id: string;
  name: string;
  badge: string;
  description: string;
  defaultVoiceId: TTSVoiceId;
}

export const NEXGPT_VOICE_PROFILES: Record<TTSVoiceId, NexGPTVoiceProfile> = {
  kore: {
    id: 'kore',
    name: 'Kore',
    geminiVoiceName: 'Kore',
    tagline: 'Bright Young-Adult Female · Enthusiastic & Natural',
    description:
      'Enthusiastic, bright, young-adult female voice with medium pitch and natural, expressive conversational delivery.',
    accentLabel: 'Gemini TTS · Female (Medium Pitch)',
    preferredEnglishBcp47: 'en-US',
    defaultPitchOffset: 1.0,
    stylePrompt: KORE_VOICE_STYLE_INSTRUCTION,
    browserVoiceHints: ['Google US English', 'Samantha', 'Aria', 'Jenny', 'Microsoft Zira', 'en-US'],
  },
  puck: {
    id: 'puck',
    name: 'Puck',
    geminiVoiceName: 'Puck',
    tagline: 'Natural British English · Crisp & Agile',
    description: 'Crisp, lively British and international English voice with bright clarity.',
    accentLabel: 'British English (en-GB)',
    preferredEnglishBcp47: 'en-GB',
    defaultPitchOffset: 1.03,
    stylePrompt:
      'Speak in a crisp, articulate, friendly British/International English tone with clear diction.',
    browserVoiceHints: ['Google UK English Female', 'Google UK English Male', 'Sonia', 'Libby', 'Daniel', 'en-GB'],
  },
  charon: {
    id: 'charon',
    name: 'Charon',
    geminiVoiceName: 'Charon',
    tagline: 'Analytical & Composed · Deep Clarity',
    description: 'Calm, composed, analytical voice designed for deep reasoning and STEM explanations.',
    accentLabel: 'Analytical Studio (en-US)',
    preferredEnglishBcp47: 'en-US',
    defaultPitchOffset: 0.94,
    stylePrompt:
      'Speak in a calm, composed, analytical, and authoritative tone suited for technical and scientific explanations.',
    browserVoiceHints: ['Google US English', 'Guy', 'Christopher', 'Alex', 'Microsoft David', 'en-US'],
  },
  zephyr: {
    id: 'zephyr',
    name: 'Zephyr',
    geminiVoiceName: 'Zephyr',
    tagline: 'Expressive Studio · Smooth & Engaging',
    description: 'Smooth, expressive voice with natural cadence for storytelling and multimodal insights.',
    accentLabel: 'Expressive Studio (en-US)',
    preferredEnglishBcp47: 'en-US',
    defaultPitchOffset: 1.02,
    stylePrompt:
      'Speak in a smooth, expressive, engaging studio narrator voice with natural inflection.',
    browserVoiceHints: ['Ava', 'Sara', 'Google US English', 'Samantha', 'en-US'],
  },
  fenrir: {
    id: 'fenrir',
    name: 'Fenrir',
    geminiVoiceName: 'Fenrir',
    tagline: 'Distinct Professional · Resonant & Direct',
    description: 'Distinct, resonant executive voice for structured briefings and architecture reviews.',
    accentLabel: 'Executive English (en-GB)',
    preferredEnglishBcp47: 'en-GB',
    defaultPitchOffset: 0.92,
    stylePrompt:
      'Speak in a confident, resonant, professional executive tone with steady pacing.',
    browserVoiceHints: ['Google UK English Male', 'Ryan', 'Oliver', 'Daniel', 'en-GB'],
  },
};

export const NEXGPT_VOICE_LIST: NexGPTVoiceProfile[] = [
  NEXGPT_VOICE_PROFILES.kore,
  NEXGPT_VOICE_PROFILES.puck,
  NEXGPT_VOICE_PROFILES.charon,
  NEXGPT_VOICE_PROFILES.zephyr,
  NEXGPT_VOICE_PROFILES.fenrir,
];

export const NEXGPT_MODEL_PROFILES: NexGPTModelProfile[] = [
  {
    id: 'gemini-3.5-flash-lite',
    name: 'Gemini 3.5 Flash-Lite',
    badge: 'Primary Engine',
    description: 'Fast, balanced multimodal intelligence with the default Gemini Kore voice.',
    defaultVoiceId: 'kore',
  },
  {
    id: 'gemini-4-hydrogen',
    name: 'Gemini 4 Flash',
    badge: 'Conversational',
    description: 'Agile, low-latency conversational profile.',
    defaultVoiceId: 'kore',
  },
  {
    id: 'gemini-4-neon',
    name: 'Gemini 4 Pro',
    badge: 'Deep Reasoning',
    description: 'Analytical profile for coding, mathematics, and research.',
    defaultVoiceId: 'kore',
  },
  {
    id: 'gemini-4-argon',
    name: 'Gemini 4 Argon',
    badge: 'Multimodal Studio',
    description: 'Expressive profile for creative writing and visual synthesis.',
    defaultVoiceId: 'kore',
  },
  {
    id: 'gemini-4-carbon',
    name: 'Gemini 4 Carbon',
    badge: 'Executive',
    description: 'Structured professional profile for briefings and architecture.',
    defaultVoiceId: 'kore',
  },
];

export const DEFAULT_MODEL_VOICE_MAP: TTSModelVoiceMap = {
  'gemini-3.5-flash-lite': 'kore',
  'gemini-4-hydrogen': 'kore',
  'gemini-4-neon': 'kore',
  'gemini-4-argon': 'kore',
  'gemini-4-carbon': 'kore',
  'gpt-4o-mini': 'kore',
};

export type PreviewSampleLanguageCode =
  | 'en'
  | 'hi'
  | 'mr'
  | 'ur'
  | 'ar'
  | 'fr'
  | 'es'
  | 'de'
  | 'zh'
  | 'ja';

export const MULTILINGUAL_SAMPLE_PHRASES: Record<
  PreviewSampleLanguageCode,
  { label: string; nativeLabel: string; sampleText: string }
> = {
  en: {
    label: 'English',
    nativeLabel: 'English',
    sampleText:
      'Hello! I am NexGPT AI speaking with the Google Gemini Kore voice. I can read any response aloud with natural, bright, and expressive clarity.',
  },
  hi: {
    label: 'Hindi',
    nativeLabel: 'हिन्दी',
    sampleText:
      'नमस्ते! मैं नेक्स-जीपीटी एआई हूँ। मैं आपके सभी उत्तरों को स्पष्ट, उत्साहपूर्ण और स्वाभाविक आवाज़ में पढ़कर सुना सकती हूँ।',
  },
  mr: {
    label: 'Marathi',
    nativeLabel: 'मराठी',
    sampleText:
      'नमस्कार! मी नेक्स-जीपीटी एआय आहे. मी तुमची सर्व उत्तरे स्पष्ट आणि नैसर्गिक आवाजात वाचून दाखवू शकते.',
  },
  ur: {
    label: 'Urdu',
    nativeLabel: 'اردو',
    sampleText:
      'السلام علیکم! میں نیکس جی پی ٹی اے آئی ہوں۔ میں آپ کے تمام جوابات کو واضح اور قدرتی آواز میں پڑھ کر سنا سکتی ہوں۔',
  },
  ar: {
    label: 'Arabic',
    nativeLabel: 'العربية',
    sampleText:
      'مرحباً! أنا نيكس جي بي تي للذكاء الاصطناعي. يمكنني قراءة جميع الإجابات بصوت طبيعي وواضح ومعبّر.',
  },
  fr: {
    label: 'French',
    nativeLabel: 'Français',
    sampleText:
      'Bonjour ! Je suis NexGPT AI avec la voix Kore de Google Gemini. Je peux lire chaque réponse à haute voix avec clarté et naturel.',
  },
  es: {
    label: 'Spanish',
    nativeLabel: 'Español',
    sampleText:
      '¡Hola! Soy NexGPT AI con la voz Kore de Google Gemini. Puedo leer cualquier respuesta en voz alta con claridad y entusiasmo.',
  },
  de: {
    label: 'German',
    nativeLabel: 'Deutsch',
    sampleText:
      'Hallo! Ich bin NexGPT AI mit der Google Gemini Kore-Stimme. Ich lese Antworten klar, natürlich und ausdrucksstark vor.',
  },
  zh: {
    label: 'Chinese',
    nativeLabel: '中文',
    sampleText:
      '你好！我是 NexGPT AI，使用 Google Gemini 的 Kore 语音，用自然、清晰、富有表现力的声音为您朗读回答。',
  },
  ja: {
    label: 'Japanese',
    nativeLabel: '日本語',
    sampleText:
      'こんにちは！Google Gemini の Kore ボイスを搭載した NexGPT AI です。自然で明るく聞き取りやすい声で回答を読み上げます。',
  },
};

export function isValidTTSVoiceId(value: unknown): value is TTSVoiceId {
  return (
    value === 'kore' ||
    value === 'puck' ||
    value === 'charon' ||
    value === 'zephyr' ||
    value === 'fenrir'
  );
}

/**
 * Resolves the voice profile for a given AI response.
 * Kore is the default NexGPT voice across all responses unless the user explicitly customized a voice in Settings.
 */
export function resolveVoiceProfileForModel(
  modelId: string | undefined,
  settings?: Partial<UserSettings>
): NexGPTVoiceProfile {
  const effectiveModelId = (
    modelId?.trim() ||
    settings?.preferredModelProfile?.trim() ||
    'gemini-3.5-flash-lite'
  ).toLowerCase();

  // 1. Check user's explicit per-model voice mapping if set
  const userModelMap = settings?.ttsModelVoices;
  if (userModelMap && isValidTTSVoiceId(userModelMap[effectiveModelId])) {
    return NEXGPT_VOICE_PROFILES[userModelMap[effectiveModelId]];
  }

  // 2. Check user's default voice preference (defaults to Kore)
  if (isValidTTSVoiceId(settings?.ttsDefaultVoice)) {
    return NEXGPT_VOICE_PROFILES[settings.ttsDefaultVoice];
  }

  // 3. Check model-specific default map (all default to Kore)
  if (isValidTTSVoiceId(DEFAULT_MODEL_VOICE_MAP[effectiveModelId])) {
    return NEXGPT_VOICE_PROFILES[DEFAULT_MODEL_VOICE_MAP[effectiveModelId]];
  }

  return NEXGPT_VOICE_PROFILES.kore;
}

export type TTSPlaybackStatus = 'idle' | 'loading' | 'playing' | 'paused' | 'error';

export interface TTSPlaybackState {
  activeMessageId: string | null;
  status: TTSPlaybackStatus;
  errorMessage: string | null;
  activeVoiceId: TTSVoiceId | null;
  activeVoiceName: string | null;
  activeModelId: string | null;
  detectedLanguageLabel: string | null;
  currentSegmentIndex: number;
  totalSegments: number;
}

const INITIAL_TTS_STATE: TTSPlaybackState = {
  activeMessageId: null,
  status: 'idle',
  errorMessage: null,
  activeVoiceId: null,
  activeVoiceName: null,
  activeModelId: null,
  detectedLanguageLabel: null,
  currentSegmentIndex: 0,
  totalSegments: 0,
};

const MAX_AUDIO_CACHE_ENTRIES = 60;

class NexGPTTTSController {
  private state: TTSPlaybackState = { ...INITIAL_TTS_STATE };
  private listeners = new Set<() => void>();
  private audioCache = new Map<string, string>(); // cacheKey -> blobUrl
  private inFlightSegmentPromises = new Map<string, Promise<string>>(); // cacheKey -> pending blobUrl promise
  private activeAudio: HTMLAudioElement | null = null;
  private activeAbortController: AbortController | null = null;
  private activeSessionToken = 0;

  // Replay context for current active message
  private lastPlayRequest: {
    messageId: string;
    rawContent: string;
    modelId?: string;
    settings?: Partial<UserSettings>;
    overrideVoiceId?: TTSVoiceId;
  } | null = null;

  // Pause/Resume coordination for multi-segment playback
  private isPausedByUser = false;
  private pauseResumeResolver: (() => void) | null = null;

  public getState(): TTSPlaybackState {
    return this.state;
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private setState(patch: Partial<TTSPlaybackState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // ignore listener errors
      }
    }
  }

  private getOrStoreCachedBlobUrl(key: string, base64Audio: string, mimeType: string): string {
    const existing = this.audioCache.get(key);
    if (existing) return existing;

    const cleanBase64 = base64Audio.includes(',') ? base64Audio.split(',')[1] : base64Audio;
    const binaryStr = atob(cleanBase64);
    const len = binaryStr.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binaryStr.charCodeAt(i);
    }
    const blob = new Blob([bytes], { type: mimeType || 'audio/wav' });
    const url = URL.createObjectURL(blob);

    if (this.audioCache.size >= MAX_AUDIO_CACHE_ENTRIES) {
      const oldestKey = this.audioCache.keys().next().value;
      if (oldestKey) {
        const oldUrl = this.audioCache.get(oldestKey);
        if (oldUrl) URL.revokeObjectURL(oldUrl);
        this.audioCache.delete(oldestKey);
      }
    }

    this.audioCache.set(key, url);
    return url;
  }

  private buildStylePromptForLanguage(
    voiceProfile: NexGPTVoiceProfile,
    segment: SpeechTextSegment,
    pitch: number
  ): string {
    const pitchNote =
      pitch > 1.08
        ? ' Maintain a slightly brighter medium-high pitch.'
        : pitch < 0.92
        ? ' Maintain a slightly warmer medium-low pitch.'
        : '';

    const languageDirectionMap: Partial<Record<SupportedSpeechLanguageCode, string>> = {
      hi: 'Deliver fluent, natural Hindi (हिन्दी) with authentic pronunciation and smooth conversational cadence.',
      mr: 'Deliver fluent, natural Marathi (मराठी) with authentic Maharashtrian pronunciation and clear articulation.',
      ur: 'Deliver fluent, natural Urdu (اردو) with authentic pronunciation and smooth conversational cadence.',
      ar: 'Deliver fluent, natural Arabic (العربية) with clear pronunciation and expressive conversational flow.',
      fr: 'Deliver fluent, natural French (Français) with authentic pronunciation and smooth intonation.',
      es: 'Deliver fluent, natural Spanish (Español) with authentic pronunciation and expressive cadence.',
      de: 'Deliver fluent, natural German (Deutsch) with clear pronunciation and natural rhythm.',
      zh: 'Deliver fluent, natural Mandarin Chinese (中文) with accurate tones and smooth conversational delivery.',
      ja: 'Deliver fluent, natural Japanese (日本語) with authentic pitch accent and smooth conversational flow.',
      ko: 'Deliver fluent, natural Korean (한국어) with clear pronunciation and natural intonation.',
      pt: 'Deliver fluent, natural Portuguese (Português) with authentic pronunciation and expressive flow.',
      ru: 'Deliver fluent, natural Russian (Русский) with clear pronunciation and natural cadence.',
      it: 'Deliver fluent, natural Italian (Italiano) with authentic pronunciation and expressive intonation.',
    };

    const langNote = languageDirectionMap[segment.lang]
      ? ` ${languageDirectionMap[segment.lang]}`
      : '';

    return `${voiceProfile.stylePrompt}${langNote}${pitchNote}`;
  }

  private async waitIfPaused(sessionToken: number): Promise<boolean> {
    while (this.isPausedByUser && sessionToken === this.activeSessionToken) {
      await new Promise<void>((resolve) => {
        this.pauseResumeResolver = resolve;
      });
    }
    return sessionToken === this.activeSessionToken;
  }

  private releaseActiveAudioElement(): void {
    if (this.activeAudio) {
      const audio = this.activeAudio;
      this.activeAudio = null;
      try {
        audio.onplaying = null;
        audio.onended = null;
        audio.onerror = null;
        audio.pause();
        audio.removeAttribute('src');
        audio.load();
      } catch {
        // ignore cleanup errors
      }
    }
  }

  private playHtmlAudioBlob(
    blobUrl: string,
    speed: number,
    pitch: number,
    sessionToken: number,
    onStartedPlaying: () => void
  ): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (sessionToken !== this.activeSessionToken) {
        resolve();
        return;
      }

      this.releaseActiveAudioElement();

      const audio = new Audio(blobUrl);
      audio.preload = 'auto';
      this.activeAudio = audio;

      const clampedSpeed = Math.min(2.0, Math.max(0.5, speed));
      const clampedPitch = Math.min(1.5, Math.max(0.5, pitch));

      const anyAudio = audio as HTMLAudioElement & {
        preservesPitch?: boolean;
        mozPreservesPitch?: boolean;
        webkitPreservesPitch?: boolean;
      };
      const preservePitch = Math.abs(clampedPitch - 1.0) < 0.04;
      anyAudio.preservesPitch = preservePitch;
      anyAudio.mozPreservesPitch = preservePitch;
      anyAudio.webkitPreservesPitch = preservePitch;
      audio.playbackRate = clampedSpeed;

      const cleanup = () => {
        audio.onplaying = null;
        audio.onended = null;
        audio.onerror = null;
        if (this.activeAudio === audio) {
          this.activeAudio = null;
        }
        try {
          audio.pause();
          audio.removeAttribute('src');
          audio.load();
        } catch {
          // ignore
        }
      };

      audio.onplaying = () => {
        if (sessionToken === this.activeSessionToken && !this.isPausedByUser) {
          onStartedPlaying();
        }
      };

      audio.onended = () => {
        cleanup();
        resolve();
      };

      audio.onerror = () => {
        cleanup();
        reject(new Error('Gemini audio stream playback failed. Tap to retry.'));
      };

      audio.play().catch((err) => {
        cleanup();
        reject(err instanceof Error ? err : new Error('Failed to start Gemini audio playback.'));
      });
    });
  }

  /**
   * Immediately stops any active speech playback, aborts pending TTS requests,
   * releases audio resources, and resets playback state to idle.
   */
  public stop(): void {
    this.activeSessionToken += 1;
    this.isPausedByUser = false;

    if (this.pauseResumeResolver) {
      const resolve = this.pauseResumeResolver;
      this.pauseResumeResolver = null;
      resolve();
    }

    if (this.activeAbortController) {
      try {
        this.activeAbortController.abort();
      } catch {
        // ignore
      }
      this.activeAbortController = null;
    }

    this.releaseActiveAudioElement();

    if (this.state.status !== 'idle' || this.state.activeMessageId !== null) {
      this.setState({ ...INITIAL_TTS_STATE });
    }
  }

  /**
   * Pauses the current Gemini audio playback without losing position.
   */
  public pause(): void {
    if (this.state.status !== 'playing') return;
    this.isPausedByUser = true;

    if (this.activeAudio && !this.activeAudio.paused) {
      try {
        this.activeAudio.pause();
      } catch {
        // ignore
      }
    }

    this.setState({ status: 'paused' });
  }

  /**
   * Resumes Gemini audio playback from the current paused position.
   */
  public resume(): void {
    if (this.state.status !== 'paused') return;
    this.isPausedByUser = false;

    if (this.activeAudio && this.activeAudio.paused) {
      this.activeAudio
        .play()
        .then(() => {
          this.setState({ status: 'playing' });
        })
        .catch(() => {
          this.setState({
            status: 'error',
            errorMessage: 'Unable to resume audio playback. Tap to retry.',
          });
        });
    } else {
      this.setState({ status: 'playing' });
    }

    if (this.pauseResumeResolver) {
      const resolve = this.pauseResumeResolver;
      this.pauseResumeResolver = null;
      resolve();
    }
  }

  /**
   * Restarts reading the active or specified AI response from the beginning.
   */
  public async replay(params?: {
    messageId: string;
    rawContent: string;
    modelId?: string;
    settings?: Partial<UserSettings>;
    overrideVoiceId?: TTSVoiceId;
  }): Promise<void> {
    const target = params || this.lastPlayRequest;
    if (!target) return;
    await this.play(target);
  }

  /**
   * Starts reading an entire AI response aloud using Google Gemini TTS ("gemini-3.8-flash-tts")
   * and the Kore prebuilt voice preset (or the user's selected Gemini voice).
   * Does not transition to 'playing' until real Gemini audio is received and playback starts.
   */
  public async play(params: {
    messageId: string;
    rawContent: string;
    modelId?: string;
    settings?: Partial<UserSettings>;
    overrideVoiceId?: TTSVoiceId;
  }): Promise<void> {
    // Enforce single active playback
    this.stop();

    const { messageId, rawContent, modelId, settings, overrideVoiceId } = params;
    this.lastPlayRequest = { ...params };

    const cleanedText = cleanMarkdownAndMathForSpeech(rawContent);
    if (!cleanedText) {
      this.setState({
        activeMessageId: messageId,
        status: 'error',
        errorMessage: 'No readable text in this response.',
      });
      return;
    }

    const voiceProfile =
      overrideVoiceId && isValidTTSVoiceId(overrideVoiceId)
        ? NEXGPT_VOICE_PROFILES[overrideVoiceId]
        : resolveVoiceProfileForModel(modelId, settings);

    const autoDetectLanguage = settings?.ttsAutoDetectLanguage ?? true;
    const speed =
      typeof settings?.ttsSpeed === 'number' && Number.isFinite(settings.ttsSpeed)
        ? Math.min(2.0, Math.max(0.5, settings.ttsSpeed))
        : 1.0;
    const pitch =
      typeof settings?.ttsPitch === 'number' && Number.isFinite(settings.ttsPitch)
        ? Math.min(1.5, Math.max(0.5, settings.ttsPitch))
        : 1.0;

    const overallDetected = autoDetectLanguage
      ? detectResponseSpeechLanguage(cleanedText, voiceProfile.preferredEnglishBcp47)
      : {
          code: 'en' as const,
          bcp47: voiceProfile.preferredEnglishBcp47,
          label: 'English',
          isMixed: false,
        };

    const segments = splitTextIntoSpeechSegments(cleanedText, {
      maxCharsPerSegment: 700,
      autoDetectLanguage,
      preferredEnglishBcp47: voiceProfile.preferredEnglishBcp47,
    });

    if (segments.length === 0) {
      return;
    }

    const sessionToken = this.activeSessionToken;
    const abortController = new AbortController();
    this.activeAbortController = abortController;

    // Remain strictly in 'loading' state until real Gemini audio arrives and begins playing
    this.setState({
      activeMessageId: messageId,
      status: 'loading',
      errorMessage: null,
      activeVoiceId: voiceProfile.id,
      activeVoiceName: voiceProfile.name,
      activeModelId: GEMINI_TTS_MODEL_ID,
      detectedLanguageLabel: overallDetected.label,
      currentSegmentIndex: 0,
      totalSegments: segments.length,
    });

    // Helper to fetch or retrieve cached Gemini TTS WAV blob URL for a segment with in-flight deduplication
    const fetchSegmentBlobUrl = async (seg: SpeechTextSegment): Promise<string> => {
      const pitchBucket = Math.round(pitch * 20) / 20;
      const cacheKey = `${GEMINI_TTS_MODEL_ID}:${voiceProfile.geminiVoiceName}:${seg.lang}:${pitchBucket}:${seg.text}`;

      const cachedUrl = this.audioCache.get(cacheKey);
      if (cachedUrl) return cachedUrl;

      const existingInFlight = this.inFlightSegmentPromises.get(cacheKey);
      if (existingInFlight) {
        return existingInFlight;
      }

      const stylePrompt = this.buildStylePromptForLanguage(voiceProfile, seg, pitch);

      const requestPromise = (async () => {
        try {
          const result = await synthesizeSpeechAudio({
            text: seg.text,
            voiceName: voiceProfile.geminiVoiceName,
            stylePrompt,
            language: seg.bcp47,
            signal: abortController.signal,
          });
          return this.getOrStoreCachedBlobUrl(cacheKey, result.audioBase64, result.mimeType);
        } catch (firstErr) {
          if (abortController.signal.aborted) {
            throw firstErr;
          }
          // Graceful language fallback preserving Kore voice identity if a language-specific annotation failed
          if (seg.lang !== 'en') {
            const fallbackResult = await synthesizeSpeechAudio({
              text: seg.text,
              voiceName: voiceProfile.geminiVoiceName,
              stylePrompt: voiceProfile.stylePrompt,
              signal: abortController.signal,
            });
            return this.getOrStoreCachedBlobUrl(
              cacheKey,
              fallbackResult.audioBase64,
              fallbackResult.mimeType
            );
          }
          throw firstErr;
        } finally {
          this.inFlightSegmentPromises.delete(cacheKey);
        }
      })();

      this.inFlightSegmentPromises.set(cacheKey, requestPromise);
      return requestPromise;
    };

    try {
      let prefetchedNextPromise: Promise<string> | null = null;

      for (let i = 0; i < segments.length; i++) {
        if (sessionToken !== this.activeSessionToken || abortController.signal.aborted) {
          return;
        }

        const stillActive = await this.waitIfPaused(sessionToken);
        if (!stillActive || abortController.signal.aborted) {
          return;
        }

        const currentSeg = segments[i];
        this.setState({
          currentSegmentIndex: i,
          detectedLanguageLabel: currentSeg.label,
        });

        let blobUrl: string;
        if (prefetchedNextPromise) {
          blobUrl = await prefetchedNextPromise;
          prefetchedNextPromise = null;
        } else {
          blobUrl = await fetchSegmentBlobUrl(currentSeg);
        }

        if (sessionToken !== this.activeSessionToken || abortController.signal.aborted) {
          return;
        }

        // Prefetch the next segment in the background while current segment plays to eliminate inter-paragraph delay
        if (i + 1 < segments.length) {
          const nextSeg = segments[i + 1];
          prefetchedNextPromise = fetchSegmentBlobUrl(nextSeg);
          // Prevent unhandled rejection warning if user stops before next segment is awaited
          prefetchedNextPromise.catch(() => {});
        }

        const stillActiveBeforePlay = await this.waitIfPaused(sessionToken);
        if (!stillActiveBeforePlay || abortController.signal.aborted) {
          return;
        }

        const onSegmentPlaying = () => {
          if (sessionToken === this.activeSessionToken && !this.isPausedByUser) {
            this.setState({ status: 'playing', errorMessage: null });
          }
        };

        await this.playHtmlAudioBlob(
          blobUrl,
          speed,
          pitch,
          sessionToken,
          onSegmentPlaying
        );
      }

      if (sessionToken === this.activeSessionToken) {
        this.releaseActiveAudioElement();
        this.setState({ ...INITIAL_TTS_STATE });
      }
    } catch (err) {
      if (sessionToken !== this.activeSessionToken || abortController.signal.aborted) {
        return;
      }
      this.releaseActiveAudioElement();
      const message =
        err instanceof Error && err.message
          ? err.message
          : 'Unable to generate Gemini Kore speech audio. Tap to retry.';
      this.setState({
        activeMessageId: messageId,
        status: 'error',
        errorMessage: message,
      });
    }
  }

  /**
   * Plays a voice preview in the Settings panel for a specific voice profile and language.
   */
  public async previewVoice(params: {
    voiceId: TTSVoiceId;
    languageCode?: PreviewSampleLanguageCode;
    settings?: Partial<UserSettings>;
    previewId?: string;
  }): Promise<void> {
    const lang: PreviewSampleLanguageCode = params.languageCode || 'en';
    const sample = MULTILINGUAL_SAMPLE_PHRASES[lang] || MULTILINGUAL_SAMPLE_PHRASES.en;
    const previewMessageId = params.previewId || `preview:${params.voiceId}:${lang}`;

    if (
      this.state.activeMessageId === previewMessageId &&
      (this.state.status === 'playing' || this.state.status === 'loading')
    ) {
      this.stop();
      return;
    }

    await this.play({
      messageId: previewMessageId,
      rawContent: sample.sampleText,
      settings: {
        ...params.settings,
        ttsAutoDetectLanguage: true,
      },
      overrideVoiceId: params.voiceId,
    });
  }
}

export const ttsController = new NexGPTTTSController();

/**
 * React hook to subscribe to TTS state for a specific message ID (or global TTS state).
 */
export function useTTSState(messageId?: string) {
  const [snapshot, setSnapshot] = useState<TTSPlaybackState>(() => ttsController.getState());

  useEffect(() => {
    return ttsController.subscribe(() => {
      setSnapshot(ttsController.getState());
    });
  }, []);

  const isThisMessageActive = Boolean(messageId && snapshot.activeMessageId === messageId);
  const messageStatus: TTSPlaybackStatus = isThisMessageActive ? snapshot.status : 'idle';

  return {
    globalState: snapshot,
    isActive: isThisMessageActive,
    status: messageStatus,
    errorMessage: isThisMessageActive ? snapshot.errorMessage : null,
    activeVoiceName: isThisMessageActive ? snapshot.activeVoiceName : null,
    detectedLanguageLabel: isThisMessageActive ? snapshot.detectedLanguageLabel : null,
    currentSegmentIndex: isThisMessageActive ? snapshot.currentSegmentIndex : 0,
    totalSegments: isThisMessageActive ? snapshot.totalSegments : 0,
  };
}
