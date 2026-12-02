import React, {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import {
  AlertCircle,
  ArrowUp,
  Camera,
  FileSpreadsheet,
  FileText,
  Film,
  Image as ImageIcon,
  Loader2,
  Mic,
  Plus,
  Presentation,
  RotateCcw,
  Square,
  X,
} from 'lucide-react';
import {
  readFileAsBase64,
  transcribeAudioRecording,
} from '../services/aiService';
import { ttsController } from '../services/ttsService';
import type { ComposerAttachment } from '../types/chat';

export interface ChatInputHandle {
  getValue: () => string;
  hasDraft: () => boolean;
  setText: (value: string) => void;
  clear: () => void;
  focus: () => void;
}

interface ChatInputProps {
  onSend: (text: string, detectedLanguage?: string | null) => void;
  onStop: () => void;
  isGenerating: boolean;
  enterToSend: boolean;
  autoFocusTrigger?: string | null;
  attachments: ComposerAttachment[];
  onSelectFiles: (files: FileList | File[]) => void;
  onRemoveAttachment: (localId: string) => void;
  onRetryAttachment?: (localId: string) => void;
  onOpenCamera: () => void;
}

function formatFileSize(bytes: number): string {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

function formatDuration(sec?: number): string {
  if (!sec || !Number.isFinite(sec) || sec <= 0) return '';
  const total = Math.round(sec);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

function getAttachmentIcon(fileName: string, fileType: string, category: string) {
  if (category === 'image') {
    return <ImageIcon className="h-4 w-4 shrink-0 text-sky-500" />;
  }
  if (category === 'video') {
    return <Film className="h-4 w-4 shrink-0 text-purple-500" />;
  }
  const lower = (fileName + ' ' + fileType).toLowerCase();
  if (
    lower.includes('sheet') ||
    lower.includes('excel') ||
    lower.endsWith('.xlsx') ||
    lower.endsWith('.xls') ||
    lower.endsWith('.csv')
  ) {
    return <FileSpreadsheet className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />;
  }
  if (
    lower.includes('presentation') ||
    lower.includes('powerpoint') ||
    lower.endsWith('.pptx') ||
    lower.endsWith('.ppt')
  ) {
    return <Presentation className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />;
  }
  return <FileText className="h-4 w-4 shrink-0 text-[var(--accent)]" />;
}

// Type declaration for browser Web Speech API fallback (used only if MediaRecorder is unavailable)
interface BrowserSpeechRecognitionInstance {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: {
    resultIndex: number;
    results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
  }) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

const MIN_TEXTAREA_HEIGHT = 40;
const SINGLE_LINE_THRESHOLD_PX = 48;

function computeMaxTextareaHeight(): number {
  if (typeof window === 'undefined') return 220;
  if (window.innerWidth >= 640) return 240;
  const visibleHeight = window.visualViewport?.height ?? window.innerHeight;
  return Math.max(104, Math.min(180, Math.floor(visibleHeight * 0.34)));
}

export const ChatInput = memo(
  forwardRef<ChatInputHandle, ChatInputProps>(function ChatInput(
    {
      onSend,
      onStop,
      isGenerating,
      enterToSend,
      autoFocusTrigger,
      attachments,
      onSelectFiles,
      onRemoveAttachment,
      onRetryAttachment,
      onOpenCamera,
    },
    ref
  ) {
    const textareaRef = useRef<HTMLTextAreaElement | null>(null);
    const plusMenuRef = useRef<HTMLDivElement | null>(null);
    const photosInputRef = useRef<HTMLInputElement | null>(null);
    const filesInputRef = useRef<HTMLInputElement | null>(null);

    // Coarse UI states ONLY: flip solely at empty<->non-empty, single<->multi-line,
    // and scroll-cap transitions — NEVER on ordinary keystrokes (0 React renders while typing!)
    const [hasText, setHasText] = useState(false);
    const [isMultiline, setIsMultiline] = useState(false);
    const [isOverflowing, setIsOverflowing] = useState(false);
    const [isPlusMenuOpen, setIsPlusMenuOpen] = useState(false);

    // Automatic multilingual voice recording & transcription state (no manual language selector)
    const [voiceState, setVoiceState] = useState<'idle' | 'listening' | 'transcribing'>('idle');
    const [voiceSeconds, setVoiceSeconds] = useState(0);
    const [voiceInterimText, setVoiceInterimText] = useState('');
    const [voiceError, setVoiceError] = useState<string | null>(null);

    // Hot-path refs to avoid React state churn and layout thrashing on every keystroke
    const hasTextRef = useRef(false);
    const isMultilineRef = useRef(false);
    const isOverflowingRef = useRef(false);
    const currentHeightRef = useRef(MIN_TEXTAREA_HEIGHT);
    const prevLengthRef = useRef(0);
    const maxHeightRef = useRef(computeMaxTextareaHeight());
    const resizeRafRef = useRef<number | null>(null);
    const pendingResizeModeRef = useRef<'grow' | 'exact' | null>(null);
    const detectedVoiceLanguageRef = useRef<string | null>(null);
    const recognitionRef = useRef<BrowserSpeechRecognitionInstance | null>(null);
    const mediaRecorderRef = useRef<MediaRecorder | null>(null);
    const mediaStreamRef = useRef<MediaStream | null>(null);
    const recordedMimeTypeRef = useRef<string>('audio/webm');
    const audioChunksRef = useRef<Blob[]>([]);
    const speechTranscriptRef = useRef<string>('');
    const voiceCancelledRef = useRef<boolean>(false);
    const isStartingVoiceRef = useRef<boolean>(false);
    const submitLockRef = useRef<boolean>(false);

    const cancelPendingResizeRaf = useCallback(() => {
      if (resizeRafRef.current !== null) {
        cancelAnimationFrame(resizeRafRef.current);
        resizeRafRef.current = null;
      }
      pendingResizeModeRef.current = null;
    }, []);

    const setCoarseHasText = useCallback((next: boolean) => {
      if (hasTextRef.current !== next) {
        hasTextRef.current = next;
        setHasText(next);
      }
    }, []);

    const setCoarseMultiline = useCallback((next: boolean) => {
      if (isMultilineRef.current !== next) {
        isMultilineRef.current = next;
        setIsMultiline(next);
      }
    }, []);

    const setCoarseOverflowing = useCallback((next: boolean) => {
      if (isOverflowingRef.current !== next) {
        isOverflowingRef.current = next;
        setIsOverflowing(next);
      }
    }, []);

    /**
     * Exact single-frame height recalculation used ONLY on shrink, viewport resize,
     * programmatic voice insertion, or the one-time single-line -> multiline width switch.
     */
    const measureAndApplyExactHeight = useCallback(
      (allowCollapseToSingleLine: boolean) => {
        const el = textareaRef.current;
        if (!el) return;
        const val = el.value;
        const trimmed = val.trim();

        if (!val.length) {
          if (currentHeightRef.current !== MIN_TEXTAREA_HEIGHT) {
            el.style.height = `${MIN_TEXTAREA_HEIGHT}px`;
            currentHeightRef.current = MIN_TEXTAREA_HEIGHT;
          }
          setCoarseOverflowing(false);
          setCoarseMultiline(false);
          return;
        }

        const maxHeight = maxHeightRef.current;
        el.style.height = `${MIN_TEXTAREA_HEIGHT}px`;
        const sh = el.scrollHeight;
        const nextHeight = Math.max(MIN_TEXTAREA_HEIGHT, Math.min(sh, maxHeight));
        el.style.height = `${nextHeight}px`;
        currentHeightRef.current = nextHeight;

        setCoarseOverflowing(sh > maxHeight);

        const hasNewline = val.includes('\n');
        if (hasNewline || sh > SINGLE_LINE_THRESHOLD_PX) {
          setCoarseMultiline(true);
        } else if (allowCollapseToSingleLine && isMultilineRef.current) {
          const isNarrowViewport =
            typeof window !== 'undefined' && window.innerWidth < 430;
          const collapseLimit = isNarrowViewport ? 18 : 34;
          if (trimmed.length <= collapseLimit && sh <= SINGLE_LINE_THRESHOLD_PX) {
            setCoarseMultiline(false);
          }
        }
      },
      [setCoarseMultiline, setCoarseOverflowing]
    );

    const clearComposer = useCallback(() => {
      cancelPendingResizeRaf();
      const el = textareaRef.current;
      if (el) {
        el.value = '';
        el.style.height = `${MIN_TEXTAREA_HEIGHT}px`;
      }
      currentHeightRef.current = MIN_TEXTAREA_HEIGHT;
      prevLengthRef.current = 0;
      detectedVoiceLanguageRef.current = null;
      setCoarseHasText(false);
      setCoarseMultiline(false);
      setCoarseOverflowing(false);
    }, [cancelPendingResizeRaf, setCoarseHasText, setCoarseMultiline, setCoarseOverflowing]);

    const setComposerText = useCallback(
      (value: string) => {
        cancelPendingResizeRaf();
        const el = textareaRef.current;
        if (!el) return;
        el.value = value;
        prevLengthRef.current = value.length;
        setCoarseHasText(value.trim().length > 0);
        measureAndApplyExactHeight(true);
        requestAnimationFrame(() => {
          if (textareaRef.current) {
            textareaRef.current.focus();
            textareaRef.current.setSelectionRange(value.length, value.length);
          }
        });
      },
      [cancelPendingResizeRaf, measureAndApplyExactHeight, setCoarseHasText]
    );

    useImperativeHandle(
      ref,
      () => ({
        getValue: () => textareaRef.current?.value ?? '',
        hasDraft: () => Boolean(textareaRef.current?.value.trim()),
        setText: setComposerText,
        clear: clearComposer,
        focus: () => textareaRef.current?.focus(),
      }),
      [clearComposer, setComposerText]
    );

    // Recalculate exact height once right when toggling between single-line and full-width multiline
    useLayoutEffect(() => {
      if (textareaRef.current && textareaRef.current.value.length > 0) {
        measureAndApplyExactHeight(false);
      }
    }, [isMultiline, measureAndApplyExactHeight]);

    // Update cached maxHeight & textarea dimensions on viewport / virtual keyboard resize
    useEffect(() => {
      const handleViewportResize = () => {
        const nextMax = computeMaxTextareaHeight();
        if (nextMax !== maxHeightRef.current) {
          maxHeightRef.current = nextMax;
          if (textareaRef.current && textareaRef.current.value.length > 0) {
            measureAndApplyExactHeight(false);
          }
        }
      };

      const vv = typeof window !== 'undefined' ? window.visualViewport : null;
      window.addEventListener('resize', handleViewportResize, { passive: true });
      window.addEventListener('nexgpt:viewportchange', handleViewportResize);
      if (vv) {
        vv.addEventListener('resize', handleViewportResize, { passive: true });
      }
      return () => {
        window.removeEventListener('resize', handleViewportResize);
        window.removeEventListener('nexgpt:viewportchange', handleViewportResize);
        if (vv) {
          vv.removeEventListener('resize', handleViewportResize);
        }
      };
    }, [measureAndApplyExactHeight]);

    useEffect(() => {
      if (typeof window !== 'undefined' && window.innerWidth >= 768) {
        textareaRef.current?.focus();
      }
    }, [autoFocusTrigger]);

    // Close Plus menu when tapping outside or pressing Escape
    useEffect(() => {
      if (!isPlusMenuOpen) return;
      const handlePointerDownOutside = (event: PointerEvent) => {
        const target = event.target as Node;
        if (plusMenuRef.current && !plusMenuRef.current.contains(target)) {
          setIsPlusMenuOpen(false);
        }
      };
      const handleEsc = (event: KeyboardEvent) => {
        if (event.key === 'Escape') {
          setIsPlusMenuOpen(false);
        }
      };
      document.addEventListener('pointerdown', handlePointerDownOutside);
      document.addEventListener('keydown', handleEsc);
      return () => {
        document.removeEventListener('pointerdown', handlePointerDownOutside);
        document.removeEventListener('keydown', handleEsc);
      };
    }, [isPlusMenuOpen]);

    // Recording duration timer
    useEffect(() => {
      if (voiceState !== 'listening') {
        setVoiceSeconds(0);
        return;
      }
      const interval = setInterval(() => {
        setVoiceSeconds((prev) => prev + 1);
      }, 1000);
      return () => clearInterval(interval);
    }, [voiceState]);

    const cleanupVoiceResources = useCallback(() => {
      isStartingVoiceRef.current = false;
      if (recognitionRef.current) {
        try {
          recognitionRef.current.onresult = null;
          recognitionRef.current.onerror = null;
          recognitionRef.current.onend = null;
          recognitionRef.current.abort();
        } catch {
          // Ignore
        }
        recognitionRef.current = null;
      }
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.ondataavailable = null;
          mediaRecorderRef.current.onstop = null;
          mediaRecorderRef.current.stop();
        } catch {
          // Ignore
        }
      }
      mediaRecorderRef.current = null;
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((t) => t.stop());
        mediaStreamRef.current = null;
      }
    }, []);

    useEffect(() => {
      return () => {
        cancelPendingResizeRaf();
        voiceCancelledRef.current = true;
        cleanupVoiceResources();
      };
    }, [cancelPendingResizeRaf, cleanupVoiceResources]);

    const flushScheduledResize = useCallback(() => {
      resizeRafRef.current = null;
      const mode = pendingResizeModeRef.current;
      pendingResizeModeRef.current = null;
      const el = textareaRef.current;
      if (!el || !mode) return;

      if (mode === 'exact') {
        measureAndApplyExactHeight(true);
        return;
      }

      const val = el.value;
      if (!val.length) return;

      const maxHeight = maxHeightRef.current;
      if (currentHeightRef.current >= maxHeight && isOverflowingRef.current) {
        if (!isMultilineRef.current) {
          setCoarseMultiline(true);
        }
        return;
      }

      // Forward growth never writes height='auto' -> zero collapse/jump
      const sh = el.scrollHeight;
      if (sh > currentHeightRef.current) {
        const nextHeight = Math.min(sh, maxHeight);
        if (nextHeight !== currentHeightRef.current) {
          el.style.height = `${nextHeight}px`;
          currentHeightRef.current = nextHeight;
        }
        if (sh > maxHeight) {
          setCoarseOverflowing(true);
        }
        if (!isMultilineRef.current && (sh > SINGLE_LINE_THRESHOLD_PX || val.includes('\n'))) {
          setCoarseMultiline(true);
        }
      } else if (!isMultilineRef.current && val.includes('\n')) {
        setCoarseMultiline(true);
      }
    }, [measureAndApplyExactHeight, setCoarseMultiline, setCoarseOverflowing]);

    /**
     * Zero-latency native input handler:
     * - Character is rendered immediately by the browser's native input engine (0ms React overhead).
     * - Performs ZERO synchronous DOM layout queries (no scrollHeight reads in input event).
     * - Coalesces both growth and shrink measurements into at most 1 rAF per paint frame.
     * - Performs O(1) non-empty check and triggers 0 React re-renders during continuous typing.
     */
    const handleNativeInput = useCallback(
      (e: React.FormEvent<HTMLTextAreaElement>) => {
        const el = e.currentTarget;
        const val = el.value;
        const len = val.length;
        const prevLen = prevLengthRef.current;
        prevLengthRef.current = len;

        // Fast empty path
        if (len === 0) {
          cancelPendingResizeRaf();
          detectedVoiceLanguageRef.current = null;
          setCoarseHasText(false);
          if (currentHeightRef.current !== MIN_TEXTAREA_HEIGHT) {
            el.style.height = `${MIN_TEXTAREA_HEIGHT}px`;
            currentHeightRef.current = MIN_TEXTAREA_HEIGHT;
          }
          setCoarseOverflowing(false);
          setCoarseMultiline(false);
          return;
        }

        // O(1) non-empty check for 99.9% of inputs (falls back to trim only on leading whitespace)
        const nextHasText = val.charCodeAt(0) > 32 || val.trim().length > 0;
        if (!nextHasText) {
          detectedVoiceLanguageRef.current = null;
        }
        setCoarseHasText(nextHasText);

        // If already capped at maxHeight and typing forward, skip even scheduling rAF
        if (len >= prevLen) {
          if (
            currentHeightRef.current >= maxHeightRef.current &&
            isOverflowingRef.current &&
            isMultilineRef.current
          ) {
            return;
          }
          if (pendingResizeModeRef.current !== 'exact') {
            pendingResizeModeRef.current = 'grow';
          }
        } else {
          // Deletion / cut: only need exact measurement if composer was expanded
          if (currentHeightRef.current <= MIN_TEXTAREA_HEIGHT && !isMultilineRef.current) {
            return;
          }
          pendingResizeModeRef.current = 'exact';
        }

        if (resizeRafRef.current === null) {
          resizeRafRef.current = requestAnimationFrame(flushScheduledResize);
        }
      },
      [
        cancelPendingResizeRaf,
        flushScheduledResize,
        setCoarseHasText,
        setCoarseMultiline,
        setCoarseOverflowing,
      ]
    );

    const appendRecognizedText = useCallback(
      (newTranscript: string, detectedLanguage?: string | null) => {
        const cleaned = newTranscript.trim();
        if (!cleaned) return;
        if (detectedLanguage && detectedLanguage.trim()) {
          detectedVoiceLanguageRef.current = detectedLanguage.trim();
        }
        const el = textareaRef.current;
        if (!el) return;
        const base = el.value.trim();
        const combined = base ? `${base} ${cleaned}` : cleaned;
        el.value = combined;
        prevLengthRef.current = combined.length;
        setCoarseHasText(true);
        measureAndApplyExactHeight(false);
        setTimeout(() => {
          if (textareaRef.current) {
            textareaRef.current.focus();
            textareaRef.current.setSelectionRange(combined.length, combined.length);
          }
        }, 40);
      },
      [measureAndApplyExactHeight, setCoarseHasText]
    );

    const normalizeRecordedMimeType = (rawType?: string): string => {
      const base = (rawType || '').split(';')[0].trim().toLowerCase();
      if (!base) return 'audio/webm';
      if (base === 'video/webm') return 'audio/webm';
      if (base === 'video/mp4' || base === 'audio/x-m4a' || base === 'audio/m4a') {
        return 'audio/mp4';
      }
      return base.startsWith('audio/') ? base : 'audio/webm';
    };

    const startVoiceRecording = async () => {
      if (isStartingVoiceRef.current || voiceState !== 'idle') return;
      ttsController.stop();
      isStartingVoiceRef.current = true;
      setVoiceError(null);
      setVoiceInterimText('');
      speechTranscriptRef.current = '';
      audioChunksRef.current = [];
      voiceCancelledRef.current = false;

      const win = window as unknown as {
        SpeechRecognition?: new () => BrowserSpeechRecognitionInstance;
        webkitSpeechRecognition?: new () => BrowserSpeechRecognitionInstance;
      };
      const SpeechRecognitionCtor = win.SpeechRecognition || win.webkitSpeechRecognition;
      const hasGetUserMedia =
        typeof navigator !== 'undefined' &&
        Boolean(navigator.mediaDevices) &&
        typeof navigator.mediaDevices.getUserMedia === 'function';

      if (!hasGetUserMedia && !SpeechRecognitionCtor) {
        isStartingVoiceRef.current = false;
        setVoiceError('Microphone access is not supported in this browser.');
        return;
      }

      let startedMediaRecorder = false;

      if (hasGetUserMedia && typeof MediaRecorder !== 'undefined') {
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        } catch (err) {
          isStartingVoiceRef.current = false;
          const errName = err instanceof Error ? err.name : '';
          if (
            errName === 'NotAllowedError' ||
            errName === 'PermissionDeniedError' ||
            errName === 'SecurityError'
          ) {
            setVoiceError(
              'Microphone permission was denied. Please enable microphone access in your browser settings.'
            );
          } else if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
            setVoiceError('No microphone was found on this device.');
          } else if (errName === 'NotReadableError' || errName === 'TrackStartError') {
            setVoiceError(
              'Your microphone is currently in use by another app. Please close it and try again.'
            );
          } else {
            setVoiceError('Could not access a microphone on this device.');
          }
          return;
        }

        if (voiceCancelledRef.current) {
          stream.getTracks().forEach((t) => t.stop());
          isStartingVoiceRef.current = false;
          return;
        }

        mediaStreamRef.current = stream;

        try {
          const preferredMimeTypes = [
            'audio/webm;codecs=opus',
            'audio/webm',
            'audio/mp4',
            'audio/ogg;codecs=opus',
          ];
          const supportedMimeType =
            preferredMimeTypes.find(
              (type) =>
                typeof MediaRecorder.isTypeSupported === 'function' &&
                MediaRecorder.isTypeSupported(type)
            ) || '';

          const recorder = supportedMimeType
            ? new MediaRecorder(stream, { mimeType: supportedMimeType })
            : new MediaRecorder(stream);

          recordedMimeTypeRef.current = normalizeRecordedMimeType(
            recorder.mimeType || supportedMimeType
          );

          recorder.ondataavailable = (ev) => {
            if (ev.data && ev.data.size > 0) {
              audioChunksRef.current.push(ev.data);
            }
          };

          recorder.start(250);
          mediaRecorderRef.current = recorder;
          startedMediaRecorder = true;
        } catch {
          stream.getTracks().forEach((t) => t.stop());
          mediaStreamRef.current = null;
        }
      }

      // Fallback to browser SpeechRecognition ONLY when MediaRecorder is unavailable/failed
      if (!startedMediaRecorder && SpeechRecognitionCtor) {
        try {
          const recognition = new SpeechRecognitionCtor();
          if (typeof navigator !== 'undefined' && navigator.language) {
            recognition.lang = navigator.language;
          }
          recognition.continuous = true;
          recognition.interimResults = true;

          recognition.onresult = (event) => {
            let finalTranscript = '';
            let interimTranscript = '';
            for (let i = 0; i < event.results.length; i++) {
              const res = event.results[i];
              if (res.isFinal) {
                finalTranscript += res[0].transcript + ' ';
              } else {
                interimTranscript += res[0].transcript;
              }
            }
            const combined = `${finalTranscript}${interimTranscript}`.trim();
            if (combined) {
              speechTranscriptRef.current = combined;
            }
            setVoiceInterimText(combined);
          };

          recognition.onerror = (event) => {
            if (event?.error === 'not-allowed' || event?.error === 'service-not-allowed') {
              setVoiceError(
                'Microphone permission was denied. Please enable microphone access in your browser settings.'
              );
              setVoiceState('idle');
            }
          };

          recognition.start();
          recognitionRef.current = recognition;
        } catch {
          isStartingVoiceRef.current = false;
          setVoiceError('Could not start voice recording in this browser.');
          return;
        }
      } else if (!startedMediaRecorder) {
        isStartingVoiceRef.current = false;
        setVoiceError('Audio recording is not supported in this browser.');
        return;
      }

      isStartingVoiceRef.current = false;
      setVoiceState('listening');
    };

    const stopVoiceAndTranscribe = async () => {
      if (voiceState !== 'listening') return;
      voiceCancelledRef.current = false;

      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop();
        } catch {
          // Ignore
        }
        recognitionRef.current = null;
      }

      const recorder = mediaRecorderRef.current;
      let recordedBlob: Blob | null = null;
      if (recorder && recorder.state !== 'inactive') {
        recordedBlob = await new Promise<Blob | null>((resolve) => {
          let settled = false;
          const finish = () => {
            if (settled) return;
            settled = true;
            clearTimeout(safetyTimer);
            const mime = normalizeRecordedMimeType(
              recorder.mimeType || recordedMimeTypeRef.current
            );
            const blob =
              audioChunksRef.current.length > 0
                ? new Blob(audioChunksRef.current, { type: mime })
                : null;
            resolve(blob);
          };

          const safetyTimer = setTimeout(finish, 3000);
          recorder.onstop = finish;

          try {
            if (recorder.state === 'recording' && typeof recorder.requestData === 'function') {
              recorder.requestData();
            }
            recorder.stop();
          } catch {
            finish();
          }
        });
      }
      mediaRecorderRef.current = null;

      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((t) => t.stop());
        mediaStreamRef.current = null;
      }

      const browserTranscript = (speechTranscriptRef.current || voiceInterimText).trim();

      if (recordedBlob && recordedBlob.size > 64) {
        setVoiceState('transcribing');
        try {
          const mimeType = normalizeRecordedMimeType(
            recordedBlob.type || recordedMimeTypeRef.current
          );
          const base64Audio = await readFileAsBase64(recordedBlob);
          const result = await transcribeAudioRecording({
            audioBase64: base64Audio,
            mimeType,
          });
          if (!voiceCancelledRef.current) {
            if (result.text) {
              appendRecognizedText(result.text, result.detectedLanguage);
            } else if (browserTranscript) {
              appendRecognizedText(browserTranscript);
            } else {
              setVoiceError('No speech was detected. Please try speaking again.');
            }
          }
        } catch (err) {
          if (!voiceCancelledRef.current) {
            if (browserTranscript) {
              appendRecognizedText(browserTranscript);
            } else {
              setVoiceError(
                err instanceof Error
                  ? err.message
                  : 'Could not transcribe audio. Please try again.'
              );
            }
          }
        } finally {
          setVoiceState('idle');
          setVoiceInterimText('');
        }
        return;
      }

      setVoiceState('idle');
      setVoiceInterimText('');
      if (browserTranscript) {
        appendRecognizedText(browserTranscript);
      } else {
        setVoiceError('No speech was detected. Please speak clearly into your microphone.');
      }
    };

    const cancelVoiceRecording = () => {
      voiceCancelledRef.current = true;
      cleanupVoiceResources();
      setVoiceState('idle');
      setVoiceInterimText('');
    };

    const hasUploadingAttachments = attachments.some((a) => a.status === 'uploading');
    const readyAttachmentsCount = attachments.filter((a) => a.status === 'ready').length;
    const canSend =
      (hasText || readyAttachmentsCount > 0) &&
      !isGenerating &&
      !hasUploadingAttachments &&
      voiceState === 'idle';

    const handleSubmit = useCallback(
      (e?: React.FormEvent) => {
        e?.preventDefault();
        const rawText = textareaRef.current?.value ?? '';
        const trimmed = rawText.trim();
        const currentCanSend =
          (trimmed.length > 0 || readyAttachmentsCount > 0) &&
          !isGenerating &&
          !hasUploadingAttachments &&
          voiceState === 'idle';

        if (!currentCanSend || submitLockRef.current) return;
        submitLockRef.current = true;
        const voiceLangHint = detectedVoiceLanguageRef.current;
        clearComposer();
        onSend(rawText, voiceLangHint);
        setTimeout(() => {
          submitLockRef.current = false;
        }, 250);
      },
      [
        clearComposer,
        hasUploadingAttachments,
        isGenerating,
        onSend,
        readyAttachmentsCount,
        voiceState,
      ]
    );

    const handleKeyDown = useCallback(
      (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
        if (e.nativeEvent.isComposing) return;

        if (enterToSend) {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            handleSubmit();
          }
        } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          handleSubmit();
        }
      },
      [enterToSend, handleSubmit]
    );

    return (
      <div className="nexgpt-composer-shell shrink-0 bg-[var(--bg-main)] px-2.5 [contain:layout_style] sm:px-6">
        <div className="mx-auto w-full max-w-[48rem]">
          {/* Voice error banner */}
          {voiceError && (
            <div
              role="alert"
              className="mb-2 flex items-center justify-between gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--danger-soft)] px-3.5 py-2 text-xs text-[var(--text-primary)]"
            >
              <div className="flex items-center gap-2">
                <AlertCircle className="h-3.5 w-3.5 shrink-0 text-[var(--danger)]" />
                <span>{voiceError}</span>
              </div>
              <button
                type="button"
                onClick={() => setVoiceError(null)}
                aria-label="Dismiss voice notice"
                className="rounded-full p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          <form
            onSubmit={handleSubmit}
            className="relative flex flex-col rounded-[26px] border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] shadow-sm transition-colors duration-150 focus-within:border-[var(--border-strong)]"
          >
            {/* Attachment Previews Area */}
            {attachments.length > 0 && (
              <div
                className="flex flex-wrap items-center gap-2 border-b border-[var(--border-subtle)]/70 px-3.5 pt-3 pb-2.5"
                aria-label="Attached files"
              >
                {attachments.map((att) => (
                  <div
                    key={att.localId}
                    className={`group relative flex items-center gap-2.5 rounded-2xl border px-2.5 py-2 text-xs transition-colors ${
                      att.status === 'error'
                        ? 'border-[var(--danger)]/50 bg-[var(--danger-soft)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-main)]'
                    }`}
                  >
                    {/* Thumbnail or Icon */}
                    {att.previewUrl && (att.category === 'image' || att.category === 'video') ? (
                      <div className="relative h-10 w-10 shrink-0 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-black">
                        <img
                          src={att.previewUrl}
                          alt={att.fileName}
                          className="h-full w-full object-cover"
                        />
                        {att.category === 'video' && (
                          <span className="absolute bottom-0.5 right-0.5 rounded bg-black/75 px-1 py-0.2 text-[9px] font-semibold text-white">
                            {formatDuration(att.videoDurationSec) || 'VID'}
                          </span>
                        )}
                      </div>
                    ) : (
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--bg-surface)]">
                        {getAttachmentIcon(att.fileName, att.fileType, att.category)}
                      </div>
                    )}

                    {/* File Metadata & Upload Progress */}
                    <div className="min-w-0 max-w-[13rem] sm:max-w-[17rem]">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-medium text-[var(--text-primary)]">
                          {att.fileName}
                        </span>
                        <span className="shrink-0 text-[10px] text-[var(--text-secondary)] tabular-nums">
                          ({formatFileSize(att.fileSize)})
                        </span>
                      </div>
                      {att.status === 'uploading' ? (
                        <div className="mt-1 space-y-1">
                          <div className="flex items-center justify-between gap-2 text-[10px] text-[var(--text-secondary)]">
                            <span className="truncate font-medium">
                              {att.stageLabel || 'Preparing attachment'}
                            </span>
                            <span className="shrink-0 tabular-nums">{att.uploadProgress}%</span>
                          </div>
                          <div className="h-1 w-full overflow-hidden rounded-full bg-[var(--bg-hover)]">
                            <div
                              style={{ width: `${att.uploadProgress}%` }}
                              className="h-full bg-[#2563eb] transition-all duration-150"
                            />
                          </div>
                        </div>
                      ) : att.status === 'error' ? (
                        <div
                          className="line-clamp-2 text-[10px] font-medium leading-tight text-[var(--danger)]"
                          title={att.errorMessage}
                        >
                          {att.errorMessage || 'Upload interrupted. Retry.'}
                        </div>
                      ) : (
                        <div className="flex items-center gap-1.5 truncate text-[10px] text-[var(--text-secondary)]">
                          <span className="shrink-0 font-semibold text-emerald-600 dark:text-emerald-400">
                            {att.stageLabel || 'Ready to send'}
                          </span>
                          {att.summaryPreview && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="truncate">{att.summaryPreview}</span>
                            </>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Retry Button for Failed Attachments */}
                    {att.status === 'error' && att.file && onRetryAttachment && (
                      <button
                        type="button"
                        onClick={() => onRetryAttachment(att.localId)}
                        aria-label={`Retry uploading ${att.fileName}`}
                        title="Retry upload"
                        className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-main)] px-2 text-[10px] font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                      >
                        <RotateCcw className="h-3 w-3" />
                        <span>Retry</span>
                      </button>
                    )}

                    {/* Remove / Cancel Attachment Button */}
                    <button
                      type="button"
                      onClick={() => onRemoveAttachment(att.localId)}
                      aria-label={
                        att.status === 'uploading'
                          ? `Cancel uploading ${att.fileName}`
                          : `Remove ${att.fileName}`
                      }
                      title={att.status === 'uploading' ? 'Cancel upload' : 'Remove attachment'}
                      className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {/* Voice Recording / Transcribing Status Bar (Automatic Multilingual Detection) */}
            {voiceState !== 'idle' && (
              <div
                role="status"
                aria-live="polite"
                className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)]/70 bg-[var(--accent-soft)] px-4 py-2 text-xs"
              >
                <div className="flex min-w-0 items-center gap-2">
                  {voiceState === 'listening' ? (
                    <>
                      <span className="relative flex h-2.5 w-2.5 shrink-0">
                        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-rose-500 opacity-75" />
                        <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-rose-500" />
                      </span>
                      <span className="font-semibold text-[var(--text-primary)]">
                        Listening...
                      </span>
                      <span className="font-mono text-[var(--text-secondary)] tabular-nums">
                        {formatDuration(voiceSeconds) || '0:00'}
                      </span>
                      {voiceInterimText && (
                        <span className="max-w-[14rem] truncate italic text-[var(--text-secondary)] sm:max-w-[22rem]">
                          &ldquo;{voiceInterimText}&rdquo;
                        </span>
                      )}
                    </>
                  ) : (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                      <span className="font-medium text-[var(--text-primary)]">
                        Transcribing speech...
                      </span>
                    </>
                  )}
                </div>

                {voiceState === 'listening' && (
                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      onClick={cancelVoiceRecording}
                      className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 py-1 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => void stopVoiceAndTranscribe()}
                      className="inline-flex items-center gap-1 rounded-full bg-[var(--accent)] px-3 py-1 text-xs font-semibold text-white transition-colors hover:bg-[var(--accent-hover)]"
                    >
                      <Square className="h-2.5 w-2.5 fill-current" />
                      <span>Done</span>
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Hidden Native File Inputs for Photos/Videos and Documents */}
            <input
              ref={photosInputRef}
              type="file"
              multiple
              accept="image/jpeg,image/png,image/webp,image/heic,image/heif,video/mp4,video/quicktime,video/webm,.jpg,.jpeg,.png,.webp,.heic,.mp4,.mov,.webm"
              onChange={(e) => {
                if (e.target.files && e.target.files.length > 0) {
                  onSelectFiles(e.target.files);
                }
                e.target.value = '';
              }}
              className="hidden"
            />
            <input
              ref={filesInputRef}
              type="file"
              multiple
              accept=".pdf,.txt,.doc,.docx,.rtf,.ppt,.pptx,.xls,.xlsx,.csv,.json,.md,.markdown,application/pdf,text/plain,text/csv,text/markdown,application/json,application/rtf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.ms-powerpoint,application/vnd.openxmlformats-officedocument.presentationml.presentation,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              onChange={(e) => {
                if (e.target.files && e.target.files.length > 0) {
                  onSelectFiles(e.target.files);
                }
                e.target.value = '';
              }}
              className="hidden"
            />

            {/* Zero-Latency Adaptive ChatGPT-Style Composer:
                Uncontrolled native <textarea> for 0ms character rendering on Android Gboard & desktop. */}
            <div
              className={`flex px-2.5 py-2 sm:px-3 sm:py-2.5 ${
                isMultiline
                  ? 'flex-wrap items-end gap-y-2'
                  : 'flex-nowrap items-center gap-x-2'
              }`}
            >
              {/* Expanding "Ask NexGPT" Native Textarea */}
              <textarea
                ref={textareaRef}
                defaultValue=""
                onInput={handleNativeInput}
                onKeyDown={handleKeyDown}
                onFocus={() => {
                  if (isPlusMenuOpen) setIsPlusMenuOpen(false);
                }}
                rows={1}
                enterKeyHint={enterToSend ? 'send' : 'enter'}
                placeholder="Ask NexGPT"
                aria-label="Ask NexGPT"
                className={`h-[40px] min-h-[40px] min-w-0 resize-none overscroll-contain bg-transparent text-[16px] leading-[1.5] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:outline-none sm:text-[0.95rem] ${
                  isOverflowing ? 'overflow-y-auto' : 'overflow-y-hidden'
                } ${
                  isMultiline
                    ? 'order-1 basis-full w-full px-2 pt-1 pb-0.5'
                    : 'order-2 flex-1 px-1.5 py-2'
                }`}
              />

              {/* LEFT: Circular Plus (+) Button & Attachment Menu */}
              <div
                ref={plusMenuRef}
                className={`relative shrink-0 ${
                  isMultiline ? 'order-2 mr-auto' : 'order-1'
                }`}
              >
                <button
                  type="button"
                  onClick={() => setIsPlusMenuOpen((prev) => !prev)}
                  disabled={isGenerating}
                  aria-label="Add attachment"
                  aria-expanded={isPlusMenuOpen}
                  aria-haspopup="menu"
                  title="Attach camera photo, photos/videos, or files"
                  className={`inline-flex h-10 w-10 touch-manipulation items-center justify-center rounded-full border transition-colors ${
                    isPlusMenuOpen
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-main)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                  } disabled:opacity-40`}
                >
                  <Plus
                    className={`h-5 w-5 transition-transform duration-150 ${
                      isPlusMenuOpen ? 'rotate-45' : ''
                    }`}
                  />
                </button>

                {/* Attachment Popover Menu: Camera, Photos, Files */}
                {isPlusMenuOpen && (
                  <div
                    role="menu"
                    aria-label="Attachment options"
                    className="nexgpt-popover-in absolute bottom-12 left-0 z-30 w-52 overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-1.5 shadow-xl"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setIsPlusMenuOpen(false);
                        onOpenCamera();
                      }}
                      className="flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                    >
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent)]">
                        <Camera className="h-4 w-4" />
                      </span>
                      <div>
                        <div className="font-semibold">Camera</div>
                        <div className="text-[11px] text-[var(--text-secondary)]">
                          Take a photograph
                        </div>
                      </div>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setIsPlusMenuOpen(false);
                        photosInputRef.current?.click();
                      }}
                      className="flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                    >
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-sky-500/12 text-sky-600 dark:text-sky-400">
                        <ImageIcon className="h-4 w-4" />
                      </span>
                      <div>
                        <div className="font-semibold">Photos</div>
                        <div className="text-[11px] text-[var(--text-secondary)]">
                          Images &amp; videos
                        </div>
                      </div>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setIsPlusMenuOpen(false);
                        filesInputRef.current?.click();
                      }}
                      className="flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                    >
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-purple-500/12 text-purple-600 dark:text-purple-400">
                        <FileText className="h-4 w-4" />
                      </span>
                      <div>
                        <div className="font-semibold">Files</div>
                        <div className="text-[11px] text-[var(--text-secondary)]">
                          PDF, Word, PPT, Excel, CSV
                        </div>
                      </div>
                    </button>
                  </div>
                )}
              </div>

              {/* RIGHT: Circular Microphone + Circular Send/Stop */}
              <div className="order-3 flex shrink-0 items-center gap-1.5">
                {/* Circular Microphone Voice Input Button */}
                <button
                  type="button"
                  onClick={() => {
                    if (voiceState === 'listening') {
                      void stopVoiceAndTranscribe();
                    } else if (voiceState === 'idle') {
                      void startVoiceRecording();
                    }
                  }}
                  disabled={isGenerating || voiceState === 'transcribing'}
                  aria-label={
                    voiceState === 'listening'
                      ? 'Stop voice recording and transcribe'
                      : 'Start voice input'
                  }
                  title={
                    voiceState === 'listening'
                      ? 'Stop recording and insert transcription'
                      : 'Voice input (auto language detection)'
                  }
                  className={`inline-flex h-10 w-10 shrink-0 touch-manipulation items-center justify-center rounded-full border transition-colors ${
                    voiceState === 'listening'
                      ? 'animate-pulse border-rose-500 bg-rose-500 text-white'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-main)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                  } disabled:opacity-40`}
                >
                  {voiceState === 'transcribing' ? (
                    <Loader2 className="h-4.5 w-4.5 animate-spin text-[var(--accent)]" />
                  ) : (
                    <Mic className="h-4.5 w-4.5" />
                  )}
                </button>

                {/* Circular Stop or Send Button */}
                {isGenerating ? (
                  <button
                    type="button"
                    onClick={onStop}
                    aria-label="Stop generating"
                    title="Stop generating"
                    className="inline-flex h-10 w-10 shrink-0 touch-manipulation items-center justify-center rounded-full bg-[var(--text-primary)] text-[var(--bg-main)] transition-opacity duration-150 hover:opacity-90"
                  >
                    <Square className="h-3.5 w-3.5 fill-current" />
                  </button>
                ) : (
                  <button
                    type="submit"
                    disabled={!canSend}
                    aria-label="Send message"
                    title="Send message"
                    className="inline-flex h-10 w-10 shrink-0 touch-manipulation items-center justify-center rounded-full bg-[var(--accent)] text-white transition-colors duration-150 hover:bg-[var(--accent-hover)] disabled:cursor-not-allowed disabled:bg-[var(--border-subtle)] disabled:text-[var(--text-muted)]"
                  >
                    <ArrowUp className="h-4.5 w-4.5 stroke-[2.25]" />
                  </button>
                )}
              </div>
            </div>
          </form>
        </div>
      </div>
    );
  })
);
