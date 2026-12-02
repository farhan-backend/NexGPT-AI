import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Camera,
  Check,
  RefreshCw,
  SwitchCamera,
  Trash2,
  Upload,
  X,
} from 'lucide-react';

interface CameraModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCaptureFile: (file: File, previewUrl: string) => void;
}

export function CameraModal({ isOpen, onClose, onCaptureFile }: CameraModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fallbackInputRef = useRef<HTMLInputElement | null>(null);

  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [isStarting, setIsStarting] = useState(false);
  const [capturedBlob, setCapturedBlob] = useState<Blob | null>(null);
  const [capturedPreviewUrl, setCapturedPreviewUrl] = useState<string | null>(null);

  const stopCameraStream = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const startCameraStream = useCallback(
    async (mode: 'environment' | 'user') => {
      stopCameraStream();
      setCameraError(null);
      setIsStarting(true);

      if (
        typeof navigator === 'undefined' ||
        !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getUserMedia !== 'function'
      ) {
        setIsStarting(false);
        setCameraError(
          'Direct camera streaming is not supported in this browser context. You can still capture or select a photo below.'
        );
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: mode },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        });
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
      } catch (err) {
        const errName = err instanceof Error ? err.name : '';
        if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
          setCameraError(
            'Camera permission was denied. Please allow camera access in your browser settings or use the native camera picker below.'
          );
        } else {
          setCameraError(
            'Could not access a live camera feed on this device. You can take or choose a photo using the button below.'
          );
        }
      } finally {
        setIsStarting(false);
      }
    },
    [stopCameraStream]
  );

  useEffect(() => {
    if (!isOpen) {
      stopCameraStream();
      setCapturedBlob(null);
      setCapturedPreviewUrl((prev) => {
        if (prev && prev.startsWith('blob:')) URL.revokeObjectURL(prev);
        return null;
      });
      setCameraError(null);
      return;
    }

    if (!capturedPreviewUrl) {
      void startCameraStream(facingMode);
    }

    return () => {
      stopCameraStream();
    };
  }, [isOpen, facingMode, capturedPreviewUrl, startCameraStream, stopCameraStream]);

  if (!isOpen) return null;

  const handleTakePhoto = () => {
    const video = videoRef.current;
    if (!video || video.videoWidth <= 0 || video.videoHeight <= 0) return;

    const canvas = document.createElement('canvas');
    const maxDim = 1600;
    const scale = Math.min(1, maxDim / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    if (facingMode === 'user') {
      ctx.translate(canvas.width, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    canvas.toBlob(
      (blob) => {
        if (!blob) return;
        const previewUrl = canvas.toDataURL('image/jpeg', 0.9);
        setCapturedBlob(blob);
        setCapturedPreviewUrl(previewUrl);
        stopCameraStream();
      },
      'image/jpeg',
      0.9
    );
  };

  const handleRetake = () => {
    setCapturedBlob(null);
    setCapturedPreviewUrl(null);
  };

  const handleAttachCaptured = () => {
    if (!capturedBlob || !capturedPreviewUrl) return;
    const fileName = `camera-photo-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.jpg`;
    const file = new File([capturedBlob], fileName, { type: 'image/jpeg' });
    onCaptureFile(file, capturedPreviewUrl);
    onClose();
  };

  const handleFallbackInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const previewUrl =
        typeof reader.result === 'string' ? reader.result : URL.createObjectURL(file);
      setCapturedBlob(file);
      setCapturedPreviewUrl(previewUrl);
      stopCameraStream();
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleFlipCamera = () => {
    setFacingMode((prev) => (prev === 'environment' ? 'user' : 'environment'));
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label="Camera capture"
    >
      <div className="relative flex w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-main)] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-3">
          <div className="flex items-center gap-2">
            <Camera className="h-4.5 w-4.5 text-[var(--accent)]" />
            <h3 className="m-0 text-sm font-semibold text-[var(--text-primary)]">
              {capturedPreviewUrl ? 'Review Captured Photograph' : 'Take a Photograph'}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close camera"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Viewport */}
        <div className="relative flex aspect-4/3 w-full items-center justify-center bg-black overflow-hidden">
          {capturedPreviewUrl ? (
            <img
              src={capturedPreviewUrl}
              alt="Captured preview"
              className="h-full w-full object-contain"
            />
          ) : cameraError ? (
            <div className="flex flex-col items-center justify-center gap-3 px-6 text-center text-white">
              <AlertCircle className="h-8 w-8 text-amber-400" />
              <p className="m-0 text-xs leading-relaxed text-neutral-200">{cameraError}</p>
              <button
                type="button"
                onClick={() => fallbackInputRef.current?.click()}
                className="inline-flex items-center gap-2 rounded-xl bg-[var(--accent)] px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-[var(--accent-hover)]"
              >
                <Upload className="h-3.5 w-3.5" />
                <span>Open Device Camera / Photo Picker</span>
              </button>
            </div>
          ) : (
            <>
              <video
                ref={videoRef}
                playsInline
                muted
                autoPlay
                className={`h-full w-full object-cover ${
                  facingMode === 'user' ? '-scale-x-100' : ''
                }`}
              />
              {isStarting && (
                <div className="absolute inset-0 flex items-center justify-center bg-black/50 text-xs text-white">
                  Starting camera...
                </div>
              )}
            </>
          )}
        </div>

        <input
          ref={fallbackInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/heic"
          capture="environment"
          onChange={handleFallbackInputChange}
          className="hidden"
        />

        {/* Controls Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-4 py-3">
          {capturedPreviewUrl ? (
            <>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleRetake}
                  className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>Retake</span>
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 text-xs font-medium text-[var(--danger)] transition-colors hover:bg-[var(--danger-soft)]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Remove</span>
                </button>
              </div>
              <button
                type="button"
                onClick={handleAttachCaptured}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[var(--accent)] px-4 text-xs font-semibold text-white transition-colors hover:bg-[var(--accent-hover)]"
              >
                <Check className="h-3.5 w-3.5" />
                <span>Attach Photo</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={handleFlipCamera}
                disabled={Boolean(cameraError)}
                aria-label="Switch front or rear camera"
                className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-40"
              >
                <SwitchCamera className="h-3.5 w-3.5" />
                <span>Flip</span>
              </button>

              <button
                type="button"
                onClick={handleTakePhoto}
                disabled={Boolean(cameraError) || isStarting}
                aria-label="Capture photograph"
                className="inline-flex h-10 items-center gap-2 rounded-full bg-[var(--accent)] px-5 text-xs font-semibold text-white shadow-sm transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-40"
              >
                <Camera className="h-4 w-4" />
                <span>Capture Photo</span>
              </button>

              <button
                type="button"
                onClick={() => fallbackInputRef.current?.click()}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <Upload className="h-3.5 w-3.5" />
                <span>Device Picker</span>
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
