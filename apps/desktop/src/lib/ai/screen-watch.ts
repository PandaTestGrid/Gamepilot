/** Local motion sampling, adaptive idle probes and event-driven, cancellable waits. */
import type { AutomationFrame } from './http-automation';

export type ScreenWatchMode = 'idle' | 'active' | 'thinking' | 'paused' | 'speaking';
export interface ScreenWatchOptions {
  readonly mode: () => ScreenWatchMode;
  readonly capture: (signal: AbortSignal) => Promise<AutomationFrame>;
  /** True if the probe emitted a response/action. False means no change of interest. */
  readonly onProbe: (frame: AutomationFrame, ratio: number) => Promise<boolean>;
  /** Best-effort persistent archive for motion seen while thinking or during idle fallback. */
  readonly onArchive?: (frame: AutomationFrame, ratio: number) => void;
  readonly sample?: (frame: AutomationFrame) => Promise<Uint8Array>;
}

const WIDTH = 64;
const HEIGHT = 36;
const SIZE = WIDTH * HEIGHT;
const HISTORY = 24;
const aborted = () => new DOMException('观察已取消', 'AbortError');

/** Ignore the clock row and the lower middle companion area; compare tile counts, not bounding boxes. */
export function screenChangeRatio(before: Uint8Array, after: Uint8Array): number {
  if (before.length !== SIZE || after.length !== SIZE) throw new Error('画面采样尺寸错误');
  let changed = 0;
  for (let i = WIDTH; i < SIZE; i++) {
    if (i >= 27 * WIDTH && i % WIDTH >= 14 && i % WIDTH < 49) continue;
    if (Math.abs(before[i]! - after[i]!) >= 15) changed++;
  }
  return changed / (SIZE - WIDTH);
}

function createSampler(): (frame: AutomationFrame) => Promise<Uint8Array> {
  let context: CanvasRenderingContext2D | null = null;
  return async ({ dataUrl }) => {
    if (!context) {
      const canvas = document.createElement('canvas');
      canvas.width = WIDTH;
      canvas.height = HEIGHT;
      context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) throw new Error('无法读取画面');
    }
    const image = new Image();
    image.src = dataUrl;
    await image.decode();
    context.drawImage(image, 0, 0, WIDTH, HEIGHT);
    const { data } = context.getImageData(0, 0, WIDTH, HEIGHT);
    const gray = new Uint8Array(SIZE);
    for (let i = 0; i < SIZE; i++) {
      const p = i * 4;
      gray[i] = Math.round(0.299 * data[p]! + 0.587 * data[p + 1]! + 0.114 * data[p + 2]!);
    }
    return gray;
  };
}

type Wake = (event: 'cancel' | 'motion' | 'speech') => void;

export class ScreenWatch {
  private readonly sample: (frame: AutomationFrame) => Promise<Uint8Array>;
  private readonly sleepers = new Set<Wake>();
  private readonly frames: AutomationFrame[] = [];
  private session?: AbortController;
  private timer?: ReturnType<typeof setTimeout>;
  private previous?: { frame: AutomationFrame; tiles: Uint8Array };
  private idleCount = 0;
  private lastProbe = -Infinity;
  private lastArchive = -Infinity;
  private lastAction = -Infinity;
  private generation = 0;
  private probing = false;
  private reading = false;

  constructor(private readonly options: ScreenWatchOptions) {
    this.sample = options.sample ?? createSampler();
  }

  start(): void {
    if (this.session) return;
    this.session = new AbortController();
    this.idleCount = 0;
    this.lastProbe = this.lastArchive = this.lastAction = -Infinity;
    this.schedule(0);
  }

  stop(): void {
    this.generation++;
    this.session?.abort();
    this.session = undefined;
    clearTimeout(this.timer);
    this.previous = undefined;
    this.frames.length = 0;
    this.probing = false;
    for (const wake of this.sleepers) wake('cancel');
  }

  userInput(): void {
    this.generation++;
    this.idleCount = 0;
    this.lastProbe = -Infinity;
    for (const wake of this.sleepers) wake('speech');
  }

  actionFinished(): void { this.lastAction = performance.now(); }

  drain(): AutomationFrame[] { return this.frames.splice(0); }

  wait(ms: number, signal: AbortSignal): Promise<void> {
    if (!this.session || signal.aborted) return Promise.reject(aborted());
    if (this.options.mode() === 'speaking') return Promise.resolve();
    let motion = this.frames.length > 0;
    const duration = Math.min(motion ? 550 : 2500, Math.max(50, ms));
    const deadline = performance.now() + duration;
    return new Promise<void>((resolve, reject) => {
      const cancel = () => wake('cancel');
      const wake: Wake = (event) => {
        if (event === 'motion') {
          if (motion) return;
          motion = true;
          const remaining = deadline - performance.now();
          if (remaining > 40) {
            clearTimeout(timer);
            timer = setTimeout(() => wake('speech'), Math.min(180, remaining));
            return;
          }
        }
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
        this.sleepers.delete(wake);
        if (event === 'cancel') reject(aborted());
        else resolve();
      };
      let timer = setTimeout(() => wake('speech'), duration);
      this.sleepers.add(wake);
      signal.addEventListener('abort', cancel, { once: true });
    });
  }

  private schedule(delay: number): void {
    this.timer = setTimeout(() => { void this.tick(); }, delay);
  }

  private async tick(): Promise<void> {
    const signal = this.session?.signal;
    if (!signal) return;
    const mode = this.options.mode();
    const period = mode === 'active' ? 120 : mode === 'thinking' ? 220 : mode === 'idle' ? 200 : 120;
    if (this.reading || mode === 'speaking' || mode === 'paused') {
      this.schedule(period);
      return;
    }
    const generation = this.generation;
    const started = performance.now();
    const current = () => !signal.aborted && this.generation === generation && this.options.mode() === mode;
    this.reading = true;
    try {
      const frame = await this.options.capture(signal);
      if (!current()) return;
      const old = this.previous;
      if (old && (old.frame.index >= frame.index || old.frame.ts > frame.ts)) return;
      const tiles = old?.frame.dataUrl === frame.dataUrl ? old.tiles : await this.sample(frame);
      if (!current() || tiles.length !== SIZE) return;
      this.previous = { frame, tiles };
      if (!old || old.tiles === tiles) return;
      const ratio = screenChangeRatio(old.tiles, tiles);
      if (mode === 'idle') this.observeIdle(frame, ratio, signal);
      else if (ratio >= (mode === 'thinking' ? 0.015 : 0.012)) {
        const added = this.remember(frame);
        if (added && mode === 'thinking') this.archive(frame, ratio);
      }
    } catch {
      // Capture/decode is best effort; a dropped frame must not abort an explicit user request.
    } finally {
      this.reading = false;
      if (!signal.aborted) this.schedule(Math.max(1, period - (performance.now() - started)));
    }
  }

  private remember(frame: AutomationFrame): boolean {
    if (this.frames.at(-1)?.dataUrl === frame.dataUrl) return false;
    this.frames.push(frame);
    if (this.frames.length > HISTORY) this.frames.shift();
    for (const wake of this.sleepers) wake('motion');
    return true;
  }

  private archive(frame: AutomationFrame, ratio: number): void {
    try {
      this.options.onArchive?.(frame, ratio);
    } catch {
      // Archiving is a side path; a storage failure must not disturb screen observation.
    }
  }

  private observeIdle(frame: AutomationFrame, ratio: number, signal: AbortSignal): void {
    const now = performance.now();
    if (this.probing || now - this.lastAction < 800) return;
    if (this.idleCount >= 6) {
      if (ratio >= 0.18 && now - this.lastArchive >= 5000) {
        this.lastArchive = now;
        if (this.remember(frame)) this.archive(frame, ratio);
      }
      return;
    }
    const quiet = this.idleCount >= 3;
    if (ratio < (quiet ? 0.15 : 0.03) || now - this.lastProbe < (quiet ? 6000 : 600)) return;
    this.probing = true;
    this.lastProbe = now;
    const generation = this.generation;
    void this.probe(frame, ratio, signal, generation);
  }

  private async probe(frame: AutomationFrame, ratio: number, signal: AbortSignal, generation: number): Promise<void> {
    try {
      const acted = await this.options.onProbe(frame, ratio);
      if (!signal.aborted && this.generation === generation) this.idleCount = acted ? 0 : this.idleCount + 1;
    } catch {
      // Do not count a network failure as a successful no-op observation.
    } finally {
      if (!signal.aborted) this.probing = false;
    }
  }
}
