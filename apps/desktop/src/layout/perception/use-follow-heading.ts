import { useEffect, useRef } from 'react';
import { perceptionDetectionReason, type PerceptionController } from './use-perception';

/** Read-only heading observation; never synthesizes movement or camera input. */
export function useFollowHeading(perception: PerceptionController | undefined, enabled: boolean) {
  const current = useRef(perception);
  useEffect(() => { current.current = perception; }, [perception]);
  useEffect(() => {
    if (!enabled) return;
    const observe = () => {
      const p = current.current;
      if (!p || p.live || p.dirty || p.error || p.observing || perceptionDetectionReason(p, true)) return;
      void p.detect();
    };
    observe();
    const timer = window.setInterval(observe, 250);
    return () => window.clearInterval(timer);
  }, [enabled]);
}
