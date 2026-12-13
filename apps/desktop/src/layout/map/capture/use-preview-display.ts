/** Acknowledge decoded preview only after a browser paint opportunity. */
import { useCallback, useEffect, useRef } from 'react';

export function usePreviewDisplay(image: string | null, scanId: string | undefined, placed: number | undefined,
  onDisplayed?: (scanId: string, placed: number) => void) {
  const ref = useRef<HTMLImageElement>(null);
  const frames = useRef<number[]>([]);
  const cancel = useCallback(() => {
    frames.current.forEach(cancelAnimationFrame);
    frames.current = [];
  }, []);
  const loaded = useCallback(() => {
    cancel();
    const element = ref.current;
    if (!image || !scanId || !placed || !onDisplayed || !element?.complete || !element.naturalWidth) return;
    frames.current = [requestAnimationFrame(() => {
      frames.current = [requestAnimationFrame(() => {
        frames.current = [];
        onDisplayed(scanId, placed);
      })];
    })];
  }, [cancel, image, onDisplayed, placed, scanId]);
  useEffect(() => {
    loaded(); // Handles identical/cached images where no new load event fires.
    return cancel;
  }, [cancel, loaded]);
  return { ref, onLoad: loaded };
}
