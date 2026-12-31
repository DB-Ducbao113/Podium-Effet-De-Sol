export const INTRO_COMPLETE_EVENT = 'peds:intro-complete';

/**
 * The cinematic start-lights intro is opt-in only so the Homepage hero and
 * LCP content are never blocked for first-time visitors or reloads.
 * Use `?intro=1`, `?intro=replay`, `?intro=1x|2x|3x`, or `?speed=1x|2x|3x`.
 */
export function shouldShowDocumentIntro(): boolean {
  if (typeof window === 'undefined') return false;
  // Only the Homepage supports the start-lights overlay.
  if (window.location.pathname !== '/') return false;

  // Always respect prefers-reduced-motion.
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) {
    return false;
  }

  try {
    const params = new URLSearchParams(window.location.search);
    const param = (params.get('intro') || params.get('speed'))?.toLowerCase();
    return (
      param === 'replay' ||
      param === '1x' ||
      param === '2x' ||
      param === '3x' ||
      param === 'true' ||
      param === '1'
    );
  } catch {
    return false;
  }
}

// Module evaluation happens once for this document, independently of router remounts.
export const initialIntroDecision = typeof window !== 'undefined' ? shouldShowDocumentIntro() : false;
