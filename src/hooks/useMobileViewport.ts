import { useEffect } from 'react';

const KEYBOARD_OPEN_THRESHOLD_PX = 120;
const ORIENTATION_WIDTH_DELTA_PX = 40;

function isMobileOrTouchViewport(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.innerWidth < 768) return true;
  const isCoarsePointer =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches;
  return isCoarsePointer && window.innerWidth < 1024;
}

function isEditableElementFocused(): boolean {
  if (typeof document === 'undefined') return false;
  const active = document.activeElement;
  if (!active || !(active instanceof HTMLElement)) return false;
  const tag = active.tagName;
  if (tag === 'TEXTAREA' || tag === 'INPUT') return true;
  return active.isContentEditable;
}

/**
 * Synchronizes the mobile visible viewport (via Visual Viewport API with window.resize fallback)
 * to CSS custom properties on <html> without triggering React re-renders during typing or keyboard
 * animations. Leaves desktop viewports untouched.
 */
export function useMobileViewport(): void {
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;

    const root = document.documentElement;
    const vv = window.visualViewport;

    let rafId: number | null = null;
    let lastWidth = vv ? Math.round(vv.width) : window.innerWidth;
    let baselineHeight = Math.max(
      window.innerHeight,
      vv ? Math.round(vv.height) : window.innerHeight
    );

    let appliedHeight = '';
    let appliedOffsetTop = '';
    let appliedKeyboardHeight = '';
    let appliedKeyboardOpen = '';
    let lastNumericHeight = baselineHeight;

    const resetToDesktopDefaults = () => {
      if (appliedHeight !== '100dvh') {
        root.style.setProperty('--app-viewport-height', '100dvh');
        appliedHeight = '100dvh';
      }
      if (appliedOffsetTop !== '0px') {
        root.style.setProperty('--app-viewport-offset-top', '0px');
        appliedOffsetTop = '0px';
      }
      if (appliedKeyboardHeight !== '0px') {
        root.style.setProperty('--app-keyboard-height', '0px');
        appliedKeyboardHeight = '0px';
      }
      if (appliedKeyboardOpen !== 'false') {
        root.dataset.keyboardOpen = 'false';
        appliedKeyboardOpen = 'false';
      }
    };

    const syncViewport = () => {
      rafId = null;

      if (!isMobileOrTouchViewport()) {
        resetToDesktopDefaults();
        return;
      }

      const currentWidth = vv ? Math.round(vv.width) : window.innerWidth;
      const layoutHeight = Math.round(window.innerHeight);
      const visibleHeight = vv ? Math.round(vv.height) : layoutHeight;
      const offsetTop = vv ? Math.max(0, Math.round(vv.offsetTop)) : 0;
      const isPinchZoomed = vv ? vv.scale > 1.02 : false;

      // Reset baseline when orientation changes
      if (Math.abs(currentWidth - lastWidth) > ORIENTATION_WIDTH_DELTA_PX) {
        lastWidth = currentWidth;
        baselineHeight = Math.max(layoutHeight, visibleHeight);
      } else if (!isPinchZoomed) {
        const editableFocused = isEditableElementFocused();
        if (visibleHeight > baselineHeight) {
          baselineHeight = visibleHeight;
        } else if (layoutHeight > baselineHeight) {
          baselineHeight = layoutHeight;
        } else if (!editableFocused && Math.abs(layoutHeight - visibleHeight) < 40) {
          // Track dynamic browser URL bar expand/collapse when keyboard is definitely closed
          baselineHeight = Math.max(visibleHeight, layoutHeight);
        }
      }

      const visualDelta = layoutHeight - visibleHeight;
      const baselineDelta = baselineHeight - visibleHeight;
      const effectiveDelta = Math.max(visualDelta, baselineDelta);

      const keyboardOpen =
        !isPinchZoomed &&
        (visualDelta >= KEYBOARD_OPEN_THRESHOLD_PX ||
          (baselineDelta >= KEYBOARD_OPEN_THRESHOLD_PX &&
            (isEditableElementFocused() || effectiveDelta >= 150)));

      const keyboardHeight = keyboardOpen ? Math.max(0, effectiveDelta) : 0;

      const nextHeightCss = `${Math.max(240, visibleHeight)}px`;
      const nextOffsetTopCss = `${offsetTop}px`;
      const nextKeyboardHeightCss = `${keyboardHeight}px`;
      const nextKeyboardOpenStr = keyboardOpen ? 'true' : 'false';

      if (appliedHeight !== nextHeightCss) {
        root.style.setProperty('--app-viewport-height', nextHeightCss);
        appliedHeight = nextHeightCss;
      }
      if (appliedOffsetTop !== nextOffsetTopCss) {
        root.style.setProperty('--app-viewport-offset-top', nextOffsetTopCss);
        appliedOffsetTop = nextOffsetTopCss;
      }
      if (appliedKeyboardHeight !== nextKeyboardHeightCss) {
        root.style.setProperty('--app-keyboard-height', nextKeyboardHeightCss);
        appliedKeyboardHeight = nextKeyboardHeightCss;
      }
      if (appliedKeyboardOpen !== nextKeyboardOpenStr) {
        root.dataset.keyboardOpen = nextKeyboardOpenStr;
        appliedKeyboardOpen = nextKeyboardOpenStr;
      }

      if (Math.abs(visibleHeight - lastNumericHeight) >= 4) {
        lastNumericHeight = visibleHeight;
        window.dispatchEvent(
          new CustomEvent('nexgpt:viewportchange', {
            detail: { visibleHeight, keyboardOpen, keyboardHeight },
          })
        );
      }
    };

    const scheduleSync = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(syncViewport);
    };

    // Initial sync
    syncViewport();

    if (vv) {
      vv.addEventListener('resize', scheduleSync, { passive: true });
      vv.addEventListener('scroll', scheduleSync, { passive: true });
    }
    window.addEventListener('resize', scheduleSync, { passive: true });
    window.addEventListener('orientationchange', scheduleSync, { passive: true });
    document.addEventListener('focusin', scheduleSync, { passive: true });
    document.addEventListener('focusout', scheduleSync, { passive: true });

    return () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (vv) {
        vv.removeEventListener('resize', scheduleSync);
        vv.removeEventListener('scroll', scheduleSync);
      }
      window.removeEventListener('resize', scheduleSync);
      window.removeEventListener('orientationchange', scheduleSync);
      document.removeEventListener('focusin', scheduleSync);
      document.removeEventListener('focusout', scheduleSync);
    };
  }, []);
}
