/**
 * AI-initiated screen ink: pure instruction → overlay-local marks mapping and painter.
 * Coordinates in instructions are normalized to the captured target window (0,0 top-left,
 * 1,1 bottom-right); marks are emitted in the ink overlay's local CSS pixels.
 */
export const AI_INK_TOP_INSET = 32;
export const AI_INK_DEFAULT_TTL_MS = 10_000;
export const AI_INK_MIN_TTL_MS = 2_000;
export const AI_INK_MAX_TTL_MS = 20_000;
export const AI_INK_LABEL_FONT_SIZE = 15;

export interface AiInkRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export type AiInkShape = 'pen' | 'marker' | 'circle' | 'ellipse' | 'label' | 'clear';

export interface AiInkInstruction {
  readonly shape: AiInkShape;
  readonly color?: string;
  readonly width?: number;
  readonly ttlMs?: number;
  readonly text?: string;
  readonly bg?: boolean;
  readonly points?: readonly (readonly [number, number])[];
  readonly x?: number;
  readonly y?: number;
  readonly cx?: number;
  readonly cy?: number;
  readonly r?: number;
  readonly rx?: number;
  readonly ry?: number;
  readonly angle?: number;
}

interface AiInkMarkBase {
  readonly id: string;
  readonly expiresAt: number;
}

export interface AiInkStrokeMark extends AiInkMarkBase {
  readonly kind: 'stroke';
  readonly points: readonly (readonly [number, number])[];
  readonly color: string;
  readonly width: number;
  readonly alpha: number;
}

export interface AiInkLabelMark extends AiInkMarkBase {
  readonly kind: 'label';
  readonly x: number;
  readonly y: number;
  readonly text: string;
  readonly color: string;
  readonly bg: boolean;
  readonly fontSize: number;
}

export type AiInkMark = AiInkStrokeMark | AiInkLabelMark;

const COLORS: Readonly<Record<string, string>> = {
  red: '#ff453a',
  coral: '#ff685c',
  rose: '#ff5c8a',
  amber: '#ffb547',
  gold: '#ffd60a',
  yellow: '#ffd60a',
  green: '#30d158',
  emerald: '#34c759',
  mint: '#63e6be',
  blue: '#0a84ff',
  sky: '#64d2ff',
  cyan: '#64d2ff',
  purple: '#bf5af2',
  violet: '#bf5af2',
  pink: '#ff5c8a',
  white: '#f5f5f7',
  black: '#1c1c1e',
  ink: '#1c1c1e',
};

export const AI_INK_COLOR_NAMES: readonly string[] = Object.keys(COLORS);

const DEFAULT_PEN_COLOR = '#ff685c';
const DEFAULT_MARK_COLOR = '#ffb547';
const DEFAULT_LABEL_COLOR = '#ffb547';
const DEFAULT_CIRCLE_COLOR = '#ffb547';

function clampUnit(value: unknown, fallback = 0): number {
  const numeric = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return Math.max(0, Math.min(1, numeric));
}

function clampedWidth(value: unknown, fallback: number): number {
  const numeric = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return Math.max(1, Math.min(40, numeric));
}

export function aiInkColor(name: string | undefined, fallback: string): string {
  if (!name) return fallback;
  const key = name.trim().toLowerCase();
  if (COLORS[key]) return COLORS[key];
  if (/^#[0-9a-f]{6}$/i.test(key)) return key;
  return fallback;
}

export function aiInkTtlMs(ttlMs: number | undefined): number {
  if (typeof ttlMs !== 'number' || !Number.isFinite(ttlMs) || ttlMs <= 0) return AI_INK_DEFAULT_TTL_MS;
  return Math.max(AI_INK_MIN_TTL_MS, Math.min(AI_INK_MAX_TTL_MS, Math.round(ttlMs)));
}

let markSequence = 0;

/** Convert one instruction into overlay marks; `clear` is handled by the caller/store. */
export function buildAiInkMarks(
  instruction: AiInkInstruction,
  rect: AiInkRect,
  options: { readonly top?: number; readonly now?: number; readonly prefix?: string } = {},
): AiInkMark[] {
  if (instruction.shape === 'clear') return [];
  if (!(rect.width > 0) || !(rect.height > 0)) return [];
  const now = options.now ?? Date.now();
  const inset = options.top ?? AI_INK_TOP_INSET;
  const prefix = options.prefix ?? 'ai';
  const expiresAt = now + aiInkTtlMs(instruction.ttlMs);
  const nextId = (): string => `${prefix}-${++markSequence}`;
  const toLocal = (point: readonly [number, number]): [number, number] => [
    rect.x + clampUnit(point[0]) * rect.width,
    rect.y + clampUnit(point[1]) * rect.height - inset,
  ];

  if (instruction.shape === 'pen' || instruction.shape === 'marker') {
    const points = (instruction.points ?? []).slice(0, 80).map(toLocal);
    if (!points.length) return [];
    const marker = instruction.shape === 'marker';
    return [{
      id: nextId(),
      kind: 'stroke',
      expiresAt,
      points,
      color: aiInkColor(instruction.color, marker ? DEFAULT_MARK_COLOR : DEFAULT_PEN_COLOR),
      width: clampedWidth(instruction.width, marker ? 18 : 4),
      alpha: marker ? 0.42 : 1,
    }];
  }

  if (instruction.shape === 'circle' || instruction.shape === 'ellipse') {
    const center = toLocal([instruction.cx ?? 0, instruction.cy ?? 0]);
    const ellipse = instruction.shape === 'ellipse';
    const rx = Math.max(2, (ellipse ? clampUnit(instruction.rx ?? 0.05) : clampUnit(instruction.r ?? 0.05)) * rect.width);
    const ry = Math.max(2, (ellipse ? clampUnit(instruction.ry ?? 0.05) * rect.height : clampUnit(instruction.r ?? 0.05) * rect.width));
    const angle = ((ellipse ? instruction.angle ?? 0 : 0) * Math.PI) / 180;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const points: [number, number][] = [];
    for (let index = 0; index <= 36; index += 1) {
      const theta = (Math.PI * 2 * index) / 36;
      const lx = rx * Math.cos(theta);
      const ly = ry * Math.sin(theta);
      points.push([center[0] + lx * cos - ly * sin, center[1] + lx * sin + ly * cos]);
    }
    return [{
      id: nextId(),
      kind: 'stroke',
      expiresAt,
      points,
      color: aiInkColor(instruction.color, DEFAULT_CIRCLE_COLOR),
      width: clampedWidth(instruction.width, 4),
      alpha: 1,
    }];
  }

  if (instruction.shape === 'label') {
    const text = (instruction.text ?? '').trim().slice(0, 80);
    if (!text) return [];
    const [x, y] = toLocal([instruction.x ?? 0, instruction.y ?? 0]);
    return [{
      id: nextId(),
      kind: 'label',
      expiresAt,
      x,
      y,
      text,
      color: aiInkColor(instruction.color, DEFAULT_LABEL_COLOR),
      bg: instruction.bg !== false,
      fontSize: AI_INK_LABEL_FONT_SIZE,
    }];
  }

  return [];
}

function paintStroke(ctx: CanvasRenderingContext2D, mark: AiInkStrokeMark): void {
  const first = mark.points[0];
  if (!first) return;
  ctx.strokeStyle = mark.color;
  ctx.fillStyle = mark.color;
  ctx.globalAlpha = mark.alpha;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (mark.points.length === 1) {
    ctx.beginPath();
    ctx.arc(first[0], first[1], Math.max(1, mark.width / 2), 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
    return;
  }
  ctx.lineWidth = mark.width;
  ctx.beginPath();
  mark.points.forEach(([x, y], index) => {
    if (index === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();
  ctx.globalAlpha = 1;
}

function paintLabel(ctx: CanvasRenderingContext2D, mark: AiInkLabelMark, width: number, height: number): void {
  ctx.font = `600 ${mark.fontSize}px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif`;
  ctx.textBaseline = 'top';
  const textWidth = ctx.measureText(mark.text).width;
  const boxWidth = textWidth + 16;
  const boxHeight = mark.fontSize + 12;
  const x = Math.max(4, Math.min(width - boxWidth - 4, mark.x));
  const y = Math.max(4, Math.min(height - boxHeight - 4, mark.y));
  if (mark.bg) {
    ctx.globalAlpha = 0.94;
    ctx.fillStyle = '#111827';
    ctx.fillRect(x, y, boxWidth, boxHeight);
    ctx.globalAlpha = 1;
  }
  ctx.strokeStyle = mark.color;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(x, y, boxWidth, boxHeight);
  ctx.fillStyle = '#ffffff';
  ctx.fillText(mark.text, x + 8, y + 6);
}

/** Paint unexpired AI marks; stale marks are ignored even before the store prunes them. */
export function paintAiInk(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  marks: readonly AiInkMark[],
  now = Date.now(),
): void {
  if (width <= 0 || height <= 0) return;
  for (const mark of marks) {
    if (mark.expiresAt <= now) continue;
    if (mark.kind === 'stroke') paintStroke(ctx, mark);
    else paintLabel(ctx, mark, width, height);
  }
  ctx.globalAlpha = 1;
}
