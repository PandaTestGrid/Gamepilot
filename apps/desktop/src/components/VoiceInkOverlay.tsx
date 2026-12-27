/** Full-screen transparent ink layer; embeds the compact bar so controls stay above the canvas. */
import { type PointerEvent as ReactPointerEvent, type ReactNode, useEffect, useRef, useState } from 'react';

import { VoiceHudOverlay } from '@/components/VoiceHudOverlay';
import { nextVoiceHudActionId } from '@/lib/voice/hud-action-id';
import {
  DEFAULT_VOICE_HUD_SETTINGS,
  VOICE_HUD_CHANNEL,
  isVoiceHudMessage,
  type VoiceHudMessage,
  type VoiceHudSettings,
} from '@/lib/voice/hud-state';
import { paintAiInk, type AiInkMark } from '@/lib/voice/ai-ink';
import { inkColorValue, paintInk, type InkStroke } from '@/lib/voice/ink';

let inkSequence = 0;

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

/** Size and repaint one canvas from normalized strokes; committed ink and the live stroke use separate layers. */
function paintCanvas(canvas: HTMLCanvasElement | null, strokes: readonly InkStroke[]): void {
  if (!canvas) return;
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  const width = Math.max(1, window.innerWidth);
  const height = Math.max(1, window.innerHeight);
  const bufferWidth = Math.round(width * dpr);
  const bufferHeight = Math.round(height * dpr);
  if (canvas.width !== bufferWidth || canvas.height !== bufferHeight) {
    canvas.width = bufferWidth;
    canvas.height = bufferHeight;
  }
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  if (strokes.length) paintInk(ctx, width, height, strokes);
}

export function VoiceInkOverlay(): ReactNode {
  const [settings, setSettings] = useState<VoiceHudSettings>(DEFAULT_VOICE_HUD_SETTINGS);
  const [aiMarks, setAiMarks] = useState<readonly AiInkMark[]>([]);
  const settingsRef = useRef(settings);
  const channel = useRef<BroadcastChannel | null>(null);
  const committedRef = useRef<HTMLCanvasElement>(null);
  const activeCanvasRef = useRef<HTMLCanvasElement>(null);
  const aiCanvasRef = useRef<HTMLCanvasElement>(null);
  const strokesRef = useRef<InkStroke[]>([]);
  const currentRef = useRef<InkStroke | null>(null);
  const drawingRef = useRef(false);
  const pointsRef = useRef<Array<readonly [number, number]>>([]);

  useEffect(() => {
    document.documentElement.style.background = 'transparent';
    document.body.style.background = 'transparent';
    document.body.style.overflow = 'hidden';
    const current = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(VOICE_HUD_CHANNEL);
    channel.current = current;
    const redraw = (): void => {
      paintCanvas(committedRef.current, strokesRef.current);
      paintCanvas(activeCanvasRef.current, currentRef.current ? [currentRef.current] : []);
    };
    const receive = (event: MessageEvent<unknown>): void => {
      const message = event.data;
      if (!isVoiceHudMessage(message)) return;
      if (message.kind === 'state') {
        settingsRef.current = message.snapshot.settings;
        setSettings(message.snapshot.settings);
        setAiMarks(message.snapshot.aiInk);
        return;
      }
      if (message.kind === 'ink-clear') {
        drawingRef.current = false;
        pointsRef.current = [];
        currentRef.current = null;
        strokesRef.current = [];
        redraw();
      }
    };
    current?.addEventListener('message', receive);
    current?.postMessage({ kind: 'request' } satisfies VoiceHudMessage);
    current?.postMessage({ kind: 'ink-has', hasInk: false } satisfies VoiceHudMessage);
    window.addEventListener('resize', redraw);
    redraw();
    return () => {
      window.removeEventListener('resize', redraw);
      current?.removeEventListener('message', receive);
      current?.close();
      channel.current = null;
    };
  }, []);

  useEffect(() => {
    const draw = (): void => {
      const canvas = aiCanvasRef.current;
      if (!canvas) return;
      const dpr = Math.max(1, window.devicePixelRatio || 1);
      const width = Math.max(1, window.innerWidth);
      const height = Math.max(1, window.innerHeight);
      const bufferWidth = Math.round(width * dpr);
      const bufferHeight = Math.round(height * dpr);
      if (canvas.width !== bufferWidth || canvas.height !== bufferHeight) {
        canvas.width = bufferWidth;
        canvas.height = bufferHeight;
      }
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      paintAiInk(ctx, width, height, aiMarks);
    };
    draw();
    window.addEventListener('resize', draw);
    return () => window.removeEventListener('resize', draw);
  }, [aiMarks]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        target.blur();
        return;
      }
      if (!settingsRef.current.inkEnabled) return;
      event.preventDefault();
      channel.current?.postMessage({
        kind: 'action',
        id: nextVoiceHudActionId(),
        action: { type: 'toggle-draw' },
      } satisfies VoiceHudMessage);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const pointOf = (event: ReactPointerEvent<HTMLCanvasElement>): readonly [number, number] => [
    clamp01(event.clientX / Math.max(1, window.innerWidth)),
    clamp01(event.clientY / Math.max(1, window.innerHeight)),
  ];

  const handlePointerDown = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    if (!settingsRef.current.inkEnabled || event.button !== 0) return;
    event.preventDefault();
    drawingRef.current = true;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture is optional; drawing still works while the pointer stays inside.
    }
    const first = pointOf(event);
    pointsRef.current = [first];
    const stroke: InkStroke = {
      id: `ink-${++inkSequence}`,
      points: [first],
      tool: settingsRef.current.inkTool,
      color: inkColorValue(settingsRef.current.inkColor),
    };
    currentRef.current = stroke;
    paintCanvas(activeCanvasRef.current, [stroke]);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    if (!drawingRef.current || !currentRef.current) return;
    event.preventDefault();
    const next = pointOf(event);
    const previous = pointsRef.current[pointsRef.current.length - 1];
    if (previous && Math.hypot(next[0] - previous[0], next[1] - previous[1]) < 0.0015) return;
    pointsRef.current = [...pointsRef.current, next];
    const stroke: InkStroke = { ...currentRef.current, points: pointsRef.current };
    currentRef.current = stroke;
    paintCanvas(activeCanvasRef.current, [stroke]);
  };

  const finish = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    if (!drawingRef.current) return;
    event.preventDefault();
    drawingRef.current = false;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // Matching capture release; ignore when capture was unavailable.
    }
    const stroke = currentRef.current;
    const collected = pointsRef.current;
    pointsRef.current = [];
    currentRef.current = null;
    if (!stroke || !collected.length) {
      paintCanvas(activeCanvasRef.current, []);
      return;
    }
    strokesRef.current = [...strokesRef.current, { ...stroke, points: collected }];
    paintCanvas(committedRef.current, strokesRef.current);
    paintCanvas(activeCanvasRef.current, []);
    channel.current?.postMessage({ kind: 'ink-has', hasInk: true } satisfies VoiceHudMessage);
  };

  const cancel = (): void => {
    drawingRef.current = false;
    pointsRef.current = [];
    currentRef.current = null;
    paintCanvas(activeCanvasRef.current, []);
  };

  return (
    <div className="fixed inset-0 overflow-hidden bg-transparent" data-testid="voice-ink-root">
      <canvas
        ref={committedRef}
        data-testid="voice-ink-committed"
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 h-full w-full"
      />
      <canvas
        ref={activeCanvasRef}
        data-testid="voice-ink-canvas"
        aria-label="屏幕画笔"
        className={`absolute inset-0 h-full w-full touch-none ${settings.inkEnabled ? 'cursor-crosshair' : 'cursor-default'}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finish}
        onPointerCancel={cancel}
        onPointerLeave={(event) => {
          if (drawingRef.current && event.buttons === 0) finish(event);
        }}
      />
      <canvas
        ref={aiCanvasRef}
        data-testid="voice-ink-ai"
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 h-full w-full"
      />
      <VoiceHudOverlay draggable={false} escape="none" />
    </div>
  );
}
