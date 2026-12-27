/** Selectable call avatar: static pilot portrait or the interactive Live2D cat. */
import { Cat, Loader2 } from 'lucide-react';
import { memo, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';

import { catReactionZone, type CatZone } from '@/lib/avatar/cat-performance';
import {
  AvatarMountCancelled,
  mountLive2D,
  type AvatarVariant,
  type Live2DAvatarController,
} from '@/lib/avatar/live2d-runtime';
import type { AvatarCharacter } from '@/lib/avatar/types';
import { playCatMeow } from '@/lib/voice/cat-sounds';
import { cn } from '@/lib/utils';
import type { LiveVideoPhase } from '@/stores/liveVideo.store';
import { PilotPortraitSvg } from './PilotPortraitSvg';
import './ai-live-avatar.css';

type RenderStatus = 'loading' | 'live2d' | 'fallback';

export interface AiLiveAvatarProps {
  readonly phase: LiveVideoPhase;
  readonly outputAnalyser?: AnalyserNode | null;
  readonly kind?: AvatarCharacter;
  readonly variant?: AvatarVariant;
  readonly interactive?: boolean;
  readonly onPoke?: (zone: CatZone) => void;
}

function supportsLive2D(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  if (/jsdom/i.test(navigator.userAgent)) return false;
  try {
    const probe = document.createElement('canvas');
    const context = probe.getContext('webgl2') ?? probe.getContext('webgl');
    if (!context) return false;
    context.getExtension('WEBGL_lose_context')?.loseContext();
    return true;
  } catch {
    return false;
  }
}

function pointerPosition(event: ReactPointerEvent<HTMLDivElement>): { x: number; y: number } | null {
  const rect = event.currentTarget.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  return {
    x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
    y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)),
  };
}

export const AiLiveAvatar = memo(function AiLiveAvatar({
  phase,
  outputAnalyser = null,
  kind = 'cat',
  variant = 'call',
  interactive = true,
  onPoke,
}: AiLiveAvatarProps) {
  const [enabled] = useState(supportsLive2D);
  const [catActivated, setCatActivated] = useState(kind === 'cat');
  const [status, setStatus] = useState<RenderStatus>(enabled ? 'loading' : 'fallback');
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const controllerRef = useRef<Live2DAvatarController | null>(null);
  const phaseRef = useRef(phase);
  const analyserRef = useRef<AnalyserNode | null>(outputAnalyser);
  const enabledRef = useRef(enabled);
  const variantRef = useRef(variant);
  const onPokeRef = useRef(onPoke);

  phaseRef.current = phase;
  analyserRef.current = outputAnalyser;
  enabledRef.current = enabled;
  variantRef.current = variant;
  onPokeRef.current = onPoke;

  useEffect(() => {
    if (kind === 'cat') setCatActivated(true);
  }, [kind]);

  useEffect(() => {
    if (!enabledRef.current || !catActivated) return undefined;
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const abort = new AbortController();
    let disposed = false;
    void mountLive2D(canvas, {
      phase: phaseRef.current,
      outputAnalyser: analyserRef.current,
      variant: variantRef.current,
      signal: abort.signal,
      onReady: () => {
        if (!disposed) setStatus('live2d');
      },
    })
      .then((controller) => {
        if (disposed || abort.signal.aborted) {
          controller.destroy();
          return;
        }
        controllerRef.current = controller;
        controller.setPhase(phaseRef.current);
        controller.setOutputAnalyser(analyserRef.current);
      })
      .catch((error: unknown) => {
        if (disposed || abort.signal.aborted || error instanceof AvatarMountCancelled) return;
        setStatus('fallback');
      });
    return () => {
      disposed = true;
      abort.abort();
      controllerRef.current?.destroy();
      controllerRef.current = null;
    };
  }, [catActivated]);

  useEffect(() => {
    controllerRef.current?.setPhase(phase);
  }, [phase]);

  useEffect(() => {
    controllerRef.current?.setOutputAnalyser(outputAnalyser);
  }, [outputAnalyser]);

  const canPoke = kind === 'cat' && interactive;
  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!canPoke) return;
    const point = pointerPosition(event);
    if (!point) return;
    controllerRef.current?.setGaze(point.x * 2 - 1, point.y * 2 - 1, true);
  };

  const handlePointerLeave = (): void => {
    controllerRef.current?.setGaze(0, 0, false);
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!canPoke || event.button !== 0) return;
    const point = pointerPosition(event);
    if (!point) return;
    const zone = catReactionZone(point.x, point.y);
    const controller = controllerRef.current;
    if (!controller) return;
    controller.poke(zone);
    playCatMeow(zone);
    onPokeRef.current?.(zone);
  };

  const renderer = kind === 'pilot' ? 'pilot' : status;
  const title = kind === 'pilot'
    ? undefined
    : status === 'live2d'
      ? interactive ? '点一点' : undefined
      : status === 'fallback' ? '小猫形象不可用' : '加载中';

  return (
    <div
      role="img"
      aria-label={kind === 'pilot' ? 'GamePilot 领航员' : 'GamePilot 小猫'}
      title={title}
      data-testid="ai-live-avatar"
      data-kind={kind}
      data-phase={phase}
      data-renderer={renderer}
      data-variant={variant}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      onPointerDown={handlePointerDown}
      className={cn(
        'ai-live-avatar relative mx-auto block aspect-square overflow-hidden rounded-full',
        variant === 'stage' && 'ai-live-avatar--stage',
      )}
    >
      {enabled && catActivated && status !== 'fallback' ? (
        <canvas
          ref={canvasRef}
          className={cn('ai-live-avatar__canvas', kind !== 'cat' && 'invisible')}
          aria-hidden="true"
        />
      ) : null}
      {kind === 'pilot' ? (
        <PilotPortraitSvg />
      ) : status === 'loading' ? (
        <span className="ai-live-avatar__status text-canvas" aria-hidden="true">
          <Loader2 className="size-5 animate-spin motion-reduce:animate-none" strokeWidth={1.75} />
        </span>
      ) : status === 'fallback' ? (
        <span className="ai-live-avatar__status text-canvas/75" aria-hidden="true">
          <Cat className="size-8" strokeWidth={1.5} />
        </span>
      ) : null}
    </div>
  );
});
