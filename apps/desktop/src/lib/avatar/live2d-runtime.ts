/** Lazily loads Cubism Core + Pixi and performs the bundled cat from call state and pokes. */
import {
  catPerformance,
  CAT_REACTION_MS,
  type CatGaze,
  type CatReaction,
  type CatZone,
} from './cat-performance';
import { mouthTargetFromSamples, nextMouthLevel, syntheticMouthTarget } from './mouth';
import type { AvatarPhase } from './types';

const MODEL_URL = `${import.meta.env.BASE_URL}live2d/models/tororo/tororo.model3.json`;
const CORE_URL = `${import.meta.env.BASE_URL}live2d/live2dcubismcore.min.js`;
const MAX_PIXEL_RATIO = 2;

export type AvatarVariant = 'call' | 'stage';

// Call uses a head-and-chest crop; the stage keeps the paws and tail in frame.
const FITS: Readonly<Record<AvatarVariant, { zoom: number; offsetX: number; offsetY: number }>> = {
  call: { zoom: 1.5, offsetX: 0, offsetY: 0.22 },
  stage: { zoom: 1.08, offsetX: 0, offsetY: 0.04 },
};

interface CubismScope {
  Live2DCubismCore?: unknown;
}

interface ParameterRange {
  readonly min: number;
  readonly max: number;
}

interface CubismCoreModel {
  readonly _model?: {
    readonly parameters?: {
      readonly ids: readonly string[];
      readonly minimumValues: ArrayLike<number>;
      readonly maximumValues: ArrayLike<number>;
    };
  };
  setParameterValueById(id: string, value: number): void;
  getParameterValueById?(id: string): number;
  addParameterValueById?(id: string, value: number): void;
}

let corePromise: Promise<void> | null = null;

function loadCubismCore(): Promise<void> {
  const scope = window as unknown as CubismScope;
  if (scope.Live2DCubismCore) return Promise.resolve();
  if (corePromise) return corePromise;
  corePromise = new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = CORE_URL;
    script.async = true;
    script.dataset.live2dCore = 'true';
    script.onload = () => {
      if (scope.Live2DCubismCore) {
        resolve();
        return;
      }
      corePromise = null;
      reject(new Error('Live2D Core 未初始化'));
    };
    script.onerror = () => {
      corePromise = null;
      reject(new Error('Live2D Core 加载失败'));
    };
    document.head.appendChild(script);
  });
  return corePromise;
}

function parameterRanges(core: CubismCoreModel): ReadonlyMap<string, ParameterRange> {
  const ranges = new Map<string, ParameterRange>();
  const raw = core._model?.parameters;
  if (!raw) return ranges;
  for (let index = 0; index < raw.ids.length; index += 1) {
    const id = raw.ids[index];
    if (!id) continue;
    const min = raw.minimumValues[index];
    const max = raw.maximumValues[index];
    if (typeof min === 'number' && typeof max === 'number') ranges.set(id, { min, max });
  }
  return ranges;
}

export class AvatarMountCancelled extends Error {
  constructor() {
    super('Live2D mount cancelled');
    this.name = 'AvatarMountCancelled';
  }
}

export interface MountLive2DOptions {
  readonly phase: AvatarPhase;
  readonly outputAnalyser?: AnalyserNode | null;
  readonly variant?: AvatarVariant;
  readonly signal?: AbortSignal;
  readonly onReady?: () => void;
}

export interface Live2DAvatarController {
  setPhase(phase: AvatarPhase): void;
  setOutputAnalyser(analyser: AnalyserNode | null): void;
  setGaze(x: number, y: number, active: boolean): void;
  poke(zone: CatZone): void;
  destroy(): void;
}

function motionForPhase(next: AvatarPhase): string | null {
  switch (next) {
    case 'connecting':
    case 'listening':
      return 'FlickUp';
    case 'speaking':
      return 'Tap';
    case 'acting':
      return 'Flick';
    case 'error':
      return 'FlickDown';
    default:
      return null;
  }
}

function motionForPoke(zone: CatZone): string {
  switch (zone) {
    case 'head':
      return 'FlickUp';
    case 'tail':
      return 'Flick';
    case 'belly':
    case 'paw':
    default:
      return 'Tap';
  }
}

export async function mountLive2D(
  canvas: HTMLCanvasElement,
  options: MountLive2DOptions,
): Promise<Live2DAvatarController> {
  const { signal } = options;
  const assertActive = (): void => {
    if (signal?.aborted) throw new AvatarMountCancelled();
  };
  assertActive();
  await loadCubismCore();
  assertActive();
  const [PIXI, live2d] = await Promise.all([
    import('pixi.js'),
    import('pixi-live2d-display/cubism4'),
  ]);
  assertActive();
  const { Live2DModel } = live2d;
  Live2DModel.registerTicker(PIXI.Ticker);
  const model = await Live2DModel.from(MODEL_URL, { autoInteract: false });
  if (signal?.aborted) {
    model.destroy({ children: true });
    throw new AvatarMountCancelled();
  }

  const host = canvas.parentElement ?? canvas;
  const initialRect = host.getBoundingClientRect();
  const width = Math.max(1, Math.round(initialRect.width || 184));
  const height = Math.max(1, Math.round(initialRect.height || 184));
  const app = new PIXI.Application({
    view: canvas,
    width,
    height,
    backgroundAlpha: 0,
    antialias: true,
    autoDensity: true,
    resolution: Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO),
  });

  const fit = FITS[options.variant ?? 'call'];
  const core = model.internalModel.coreModel as unknown as CubismCoreModel;
  const ranges = parameterRanges(core);

  let destroyed = false;
  let phase: AvatarPhase = options.phase;
  let outputAnalyser: AnalyserNode | null = options.outputAnalyser ?? null;
  let mouth = 0;
  let lastFrameAt = performance.now();
  let mouthSamples = new Float32Array(0);
  let observer: ResizeObserver | null = null;
  let gaze: CatGaze = { x: 0, y: 0, active: false };
  let reaction: CatReaction | null = null;

  function playMotion(group: string): void {
    void model.motion(group).catch(() => false);
  }

  function layout(): void {
    const baseWidth = Math.max(1, model.internalModel.width);
    const baseHeight = Math.max(1, model.internalModel.height);
    const screenWidth = app.screen.width;
    const screenHeight = app.screen.height;
    const scale = Math.max(screenWidth / baseWidth, screenHeight / baseHeight) * fit.zoom;
    model.scale.set(scale);
    model.anchor.set(0.5, 0.5);
    model.position.set(
      screenWidth * (0.5 + fit.offsetX),
      screenHeight * (0.5 + fit.offsetY),
    );
  }

  function resize(): void {
    if (destroyed) return;
    const rect = host.getBoundingClientRect();
    const nextWidth = Math.max(1, Math.round(rect.width));
    const nextHeight = Math.max(1, Math.round(rect.height));
    if (nextWidth === app.screen.width && nextHeight === app.screen.height) return;
    app.renderer.resize(nextWidth, nextHeight);
    layout();
  }

  const onBeforeModelUpdate = (): void => {
    if (destroyed) return;
    const now = performance.now();
    const elapsedMs = Math.min(100, Math.max(0, now - lastFrameAt));
    lastFrameAt = now;
    let target = 0;
    if (outputAnalyser) {
      if (mouthSamples.length !== outputAnalyser.fftSize) {
        mouthSamples = new Float32Array(outputAnalyser.fftSize);
      }
      outputAnalyser.getFloatTimeDomainData(mouthSamples);
      target = mouthTargetFromSamples(mouthSamples);
    } else if (phase === 'speaking') {
      target = syntheticMouthTarget(now);
    }
    mouth = nextMouthLevel(mouth, target, elapsedMs);

    if (reaction && now - reaction.startedAtMs >= CAT_REACTION_MS[reaction.zone]) reaction = null;
    const frame = catPerformance({ phase, nowMs: now, mouth, gaze, reaction });
    for (const [id, value] of Object.entries(frame.params)) {
      const range = ranges.get(id);
      if (!range) continue;
      core.setParameterValueById(id, Math.max(range.min, Math.min(range.max, value)));
    }
    for (const [id, delta] of Object.entries(frame.additions)) {
      const range = ranges.get(id);
      if (!range || Math.abs(delta) < 0.001) continue;
      if (typeof core.addParameterValueById === 'function') {
        core.addParameterValueById(id, delta);
      } else if (typeof core.getParameterValueById === 'function') {
        const current = core.getParameterValueById(id);
        core.setParameterValueById(id, Math.max(range.min, Math.min(range.max, current + delta)));
      }
    }
  };

  function resizeListener(): void {
    resize();
  }

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    observer?.disconnect();
    observer = null;
    window.removeEventListener('resize', resizeListener);
    model.internalModel.off('beforeModelUpdate', onBeforeModelUpdate);
    try {
      app.stage.removeChild(model);
    } catch {
      // Stage may already be gone during a forced unmount.
    }
    try {
      model.destroy({ children: true });
    } catch {
      // Model teardown must still release the renderer below.
    }
    try {
      app.destroy(false);
    } catch {
      // Renderer loss is harmless when the canvas is being unmounted.
    }
  }

  try {
    app.stage.addChild(model);
    layout();
    model.internalModel.on('beforeModelUpdate', onBeforeModelUpdate);
    const initialMotion = motionForPhase(phase);
    if (initialMotion) playMotion(initialMotion);
    if (typeof ResizeObserver === 'function') {
      observer = new ResizeObserver(resize);
      observer.observe(host);
    }
    window.addEventListener('resize', resizeListener);
    const controller: Live2DAvatarController = {
      setPhase: (next) => {
        if (destroyed || next === phase) return;
        phase = next;
        const group = motionForPhase(next);
        if (group) playMotion(group);
      },
      setOutputAnalyser: (next) => {
        if (destroyed) return;
        outputAnalyser = next;
      },
      setGaze: (x, y, active) => {
        if (destroyed) return;
        gaze = active ? { x, y, active: true } : { x: 0, y: 0, active: false };
      },
      poke: (zone) => {
        if (destroyed) return;
        reaction = { zone, startedAtMs: performance.now() };
        playMotion(motionForPoke(zone));
      },
      destroy,
    };
    options.onReady?.();
    return controller;
  } catch (error) {
    destroy();
    throw error;
  }
}
