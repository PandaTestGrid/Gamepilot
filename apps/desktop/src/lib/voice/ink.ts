/** On-screen ink palette, stroke model and canvas painter for the foreground overlay. */
export type InkTool = 'pen' | 'marker';

export interface InkPaletteColor {
  readonly id: string;
  readonly label: string;
  readonly value: string;
}

export const INK_PALETTE: readonly InkPaletteColor[] = [
  { id: 'red', label: '红', value: '#ff453a' },
  { id: 'yellow', label: '黄', value: '#ffd60a' },
  { id: 'blue', label: '蓝', value: '#0a84ff' },
  { id: 'green', label: '绿', value: '#30d158' },
  { id: 'purple', label: '紫', value: '#bf5af2' },
  { id: 'white', label: '白', value: '#f5f5f7' },
  { id: 'black', label: '黑', value: '#1c1c1e' },
];

export const DEFAULT_INK_TOOL: InkTool = 'pen';
export const DEFAULT_INK_COLOR = 'red';

export function inkColorValue(id: string): string {
  return INK_PALETTE.find((color) => color.id === id)?.value ?? INK_PALETTE[0]!.value;
}

export function isInkTool(value: unknown): value is InkTool {
  return value === 'pen' || value === 'marker';
}

export function isInkColor(value: unknown): value is string {
  return typeof value === 'string' && INK_PALETTE.some((color) => color.id === value);
}

export interface InkStroke {
  readonly id: string;
  readonly points: readonly (readonly [number, number])[];
  readonly tool: InkTool;
  readonly color: string;
}

export interface InkContext {
  strokeStyle: string | CanvasGradient | CanvasPattern;
  fillStyle: string | CanvasGradient | CanvasPattern;
  globalAlpha: number;
  lineWidth: number;
  lineCap: CanvasLineCap;
  lineJoin: CanvasLineJoin;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  arc(x: number, y: number, radius: number, startAngle: number, endAngle: number): void;
  fill(): void;
  stroke(): void;
}

/** Paint normalized freehand strokes; pen is thin and opaque, marker is broad and translucent. */
export function paintInk(
  ctx: InkContext,
  width: number,
  height: number,
  strokes: readonly InkStroke[],
): void {
  if (width <= 0 || height <= 0) return;
  const unit = Math.min(width, height);
  for (const stroke of strokes) {
    const points = stroke.points;
    if (!points.length) continue;
    const marker = stroke.tool === 'marker';
    const lineWidth = marker ? Math.max(10, unit * 0.011) : Math.max(2.5, unit * 0.0035);
    ctx.strokeStyle = stroke.color;
    ctx.fillStyle = stroke.color;
    ctx.globalAlpha = marker ? 0.42 : 1;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (points.length === 1) {
      const point = points[0]!;
      ctx.beginPath();
      ctx.arc(point[0] * width, point[1] * height, lineWidth / 2, 0, Math.PI * 2);
      ctx.fill();
      continue;
    }
    ctx.lineWidth = lineWidth;
    ctx.beginPath();
    points.forEach((point, index) => {
      if (index === 0) ctx.moveTo(point[0] * width, point[1] * height);
      else ctx.lineTo(point[0] * width, point[1] * height);
    });
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}
