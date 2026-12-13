/** Serial, latest-frame-only depth preview scheduling; no rendering or device IO. */
export interface DepthPreviewFrame {
  readonly key: string;
  readonly image: string;
}

/** Schedule one callback and return its cancellation function. */
export type DepthPreviewSchedule = (callback: () => void, delayMs: number) => () => void;

/**
 * The engine answers ...忙，请稍后重试 when two callers want the same single model worker (the preview
 * panes and a route share them). Nothing is wrong: the next frame simply tries again.
 */
export const isBusyError = (error: unknown): boolean => String(error).includes('忙，请稍后重试');

export interface DepthPreviewLoopOptions<T> {
  readonly getFrame: () => DepthPreviewFrame | null;
  readonly estimate: (image: string) => Promise<T>;
  readonly onResult: (result: T, elapsedMs: number) => void;
  readonly onError: (error: unknown) => void;
  /** Errors for which the loop drops the frame and carries on instead of stopping. */
  readonly isTransient?: (error: unknown) => boolean;
  /** Idle budget after each inference, leaving CPU time for the live stream. */
  readonly idleMs?: number;
  readonly now?: () => number;
  readonly schedule?: DepthPreviewSchedule;
}

const scheduleTimeout: DepthPreviewSchedule = (callback, delayMs) => {
  const timer = setTimeout(callback, delayMs);
  return () => clearTimeout(timer);
};

/** Starts immediately. Errors stop the loop unless isTransient says otherwise; stop also discards any in-flight result. */
export function createDepthPreviewLoop<T>({
  getFrame,
  estimate,
  onResult,
  onError,
  isTransient,
  idleMs = 250,
  now = () => performance.now(),
  schedule = scheduleTimeout,
}: DepthPreviewLoopOptions<T>): { stop(): void } {
  let stopped = false;
  let lastKey: string | undefined;
  let cancelTimer: (() => void) | undefined;

  const stop = (): void => {
    stopped = true;
    cancelTimer?.();
    cancelTimer = undefined;
  };

  const enqueue = (delayMs: number): void => {
    if (stopped) return;
    cancelTimer = schedule(() => {
      cancelTimer = undefined;
      void tick();
    }, delayMs);
  };

  const tick = async (): Promise<void> => {
    if (stopped) return;
    try {
      const frame = getFrame();
      if (!frame || frame.key === lastKey) {
        enqueue(100);
        return;
      }
      lastKey = frame.key;
      const started = now();
      const result = await estimate(frame.image);
      if (stopped) return;
      onResult(result, Math.max(0, now() - started));
      // Read the latest frame only after inference completes, never queue captured frames.
      enqueue(idleMs);
    } catch (error: unknown) {
      if (stopped) return;
      if (isTransient?.(error)) { enqueue(idleMs); return; }
      stop();
      onError(error);
    }
  };

  void tick();
  return { stop };
}
