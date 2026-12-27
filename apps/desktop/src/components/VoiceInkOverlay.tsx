/** Full-screen transparent ink layer; embeds the compact bar so controls stay above the canvas. */
import { type PointerEvent as ReactPointerEvent, type ReactNode, useEffect, useRef, useState } from 'react';

import { VoiceHudOverlay } from '@/components/VoiceHudOverlay';
import {
  DEFAULT_VOICE_HUD_SETTINGS,
  VOICE_HUD_CHANNEL,
  isVoiceHudMessage,
  type VoiceHudMessage,
  type VoiceHudSettings,
} from '@/lib/voice/hud-state';
import { inkColorValue, paintInk, type InkStroke } from '@/lib/voice/ink';

let inkSequence = 0;

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

export function VoiceInkOverlay(): ReactNode {
  const [settings, setSettings] = useState<VoiceHudSettings>(DEFAULT_VOICE_HUD_SETTINGS);
  const [strokes, setStrokes] = useState<readonly InkStroke[]>([]);
  const [active, setActive] = useState<InkStroke | null>(null);
  const [viewport, setViewport] = useState(0);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const channel = useRef<BroadcastChannel | null>(null);
  const drawing = useRef(false);
  const points = useRef<Array<readonly [number, number]>>([]);
  const activeRef = useRef<InkStroke | null>(null);

  useEffect(() => {
    document.documentElement.style.background = 'transparent';
    document.body.style.background = 'transparent';
    document.body.style.overflow = 'hidden';
    const current = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(VOICE_HUD_CHANNEL);
    channel.current = current;
    if (!current) return undefined;
    const receive = (event: MessageEvent<unknown>): void => {
      const message = event.data;
      if (!isVoiceHudMessage(message)) return;
      if (message.kind === 'state') {
        setSettings(message.snapshot.settings);
        return;
      }
      if (message.kind === 'ink-clear') {
        drawing.current = false;
        points.current = [];
        activeRef.current = null;
        setActive(null);
        setStrokes([]);
      }
    };
    current.addEventListener('message', receive);
    current.postMessage({ kind: 'request' } satisfies VoiceHudMessage);
    current.postMessage({ kind: 'ink-has', hasInk: false } satisfies VoiceHudMessage);
    return () => {
      current.removeEventListener('message', receive);
      current.close();
      channel.current = null;
    };
  }, []);

  useEffect(() => {
    const onResize = (): void => setViewport((value) => value + 1);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const width = Math.max(1, window.innerWidth);
    const height = Math.max(1, window.innerHeight);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    paintInk(ctx, width, height, active ? [...strokes, active] : strokes);
  }, [strokes, active, viewport]);

  const post = (message: VoiceHudMessage): void => {
    channel.current?.postMessage(message);
  };

  const pointOf = (event: ReactPointerEvent<HTMLCanvasElement>): readonly [number, number] => [
    clamp01(event.clientX / Math.max(1, window.innerWidth)),
    clamp01(event.clientY / Math.max(1, window.innerHeight)),
  ];

  const handlePointerDown = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    if (!settings.inkEnabled || event.button !== 0) return;
    event.preventDefault();
    drawing.current = true;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture is optional; drawing still works while the pointer stays inside.
    }
    const first = pointOf(event);
    points.current = [first];
    const stroke: InkStroke = {
      id: `ink-${++inkSequence}`,
      points: [first],
      tool: settings.inkTool,
      color: inkColorValue(settings.inkColor),
    };
    activeRef.current = stroke;
    setActive(stroke);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    if (!drawing.current || !activeRef.current) return;
    event.preventDefault();
    const next = pointOf(event);
    const previous = points.current[points.current.length - 1];
    if (previous && Math.hypot(next[0] - previous[0], next[1] - previous[1]) < 0.0015) return;
    points.current = [...points.current, next];
    const stroke: InkStroke = { ...activeRef.current, points: points.current };
    activeRef.current = stroke;
    setActive(stroke);
  };

  const finish = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    if (!drawing.current) return;
    event.preventDefault();
    drawing.current = false;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // Matching capture release; ignore when capture was unavailable.
    }
    const stroke = activeRef.current;
    const collected = points.current;
    points.current = [];
    activeRef.current = null;
    setActive(null);
    if (!stroke || !collected.length) return;
    setStrokes((current) => [...current, { ...stroke, points: collected }]);
    post({ kind: 'ink-has', hasInk: true });
  };

  const cancel = (): void => {
    drawing.current = false;
    points.current = [];
    activeRef.current = null;
    setActive(null);
  };

  return (
    <div className="fixed inset-0 overflow-hidden bg-transparent" data-testid="voice-ink-root">
      <canvas
        ref={canvasRef}
        data-testid="voice-ink-canvas"
        aria-label="屏幕画笔"
        className={`absolute inset-0 touch-none ${settings.inkEnabled ? 'cursor-crosshair' : 'cursor-default'}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finish}
        onPointerCancel={cancel}
        onPointerLeave={(event) => {
          if (drawing.current && event.buttons === 0) finish(event);
        }}
      />
      {settings.inkEnabled ? <VoiceHudOverlay draggable={false} /> : null}
    </div>
  );
}
