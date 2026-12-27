/** Screen annotations: normalized freehand strokes shared by the live cursor and duplex frames. */
export type MarkupPoint = readonly [number, number];

export interface ScreenMarkupStroke {
  readonly id: string;
  readonly points: readonly MarkupPoint[];
}

/** Minimal 2D context surface used to paint annotations; CanvasRenderingContext2D satisfies it. */
export interface MarkupContext {
  strokeStyle: string | CanvasGradient | CanvasPattern;
  fillStyle: string | CanvasGradient | CanvasPattern;
  lineWidth: number;
  lineCap: CanvasLineCap;
  lineJoin: CanvasLineJoin;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  arc(x: number, y: number, radius: number, startAngle: number, endAngle: number): void;
  stroke(): void;
  fill(): void;
}

export function markupPath(points: readonly MarkupPoint[]): string {
  const first = points[0];
  if (!first) return '';
  return `M ${first[0]} ${first[1]}` + points.slice(1).map(([x, y]) => ` L ${x} ${y}`).join('');
}

/** Freehand strokes are red with a light halo so they stay readable on dark and bright windows. */
export function paintScreenMarkup(
  ctx: MarkupContext,
  width: number,
  height: number,
  strokes: readonly ScreenMarkupStroke[],
): void {
  if (!strokes.length || width <= 0 || height <= 0) return;
  const baseWidth = Math.max(2, Math.round(Math.min(width, height) * 0.004));
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const stroke of strokes) {
    if (!stroke.points.length) continue;
    if (stroke.points.length === 1) {
      const point = stroke.points[0];
      if (!point) continue;
      const [x, y] = point;
      const radius = baseWidth;
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      ctx.beginPath();
      ctx.arc(x * width, y * height, radius + 1.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ff3b30';
      ctx.beginPath();
      ctx.arc(x * width, y * height, radius, 0, Math.PI * 2);
      ctx.fill();
      continue;
    }
    const trace = (): void => {
      ctx.beginPath();
      stroke.points.forEach(([x, y], index) => {
        if (index === 0) ctx.moveTo(x * width, y * height);
        else ctx.lineTo(x * width, y * height);
      });
    };
    ctx.strokeStyle = 'rgba(255,255,255,0.92)';
    ctx.lineWidth = baseWidth + 2;
    trace();
    ctx.stroke();
    ctx.strokeStyle = '#ff3b30';
    ctx.lineWidth = baseWidth;
    trace();
    ctx.stroke();
  }
}

/** Draw annotations over an engine frame and return a new JPEG data URL. */
export async function compositeMarkupJpeg(
  dataUrl: string,
  strokes: readonly ScreenMarkupStroke[],
): Promise<string> {
  if (!strokes.length) return dataUrl;
  const image = new Image();
  const loaded = new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error('无法读取当前画面帧'));
  });
  image.src = dataUrl;
  await loaded;
  const width = image.naturalWidth || image.width;
  const height = image.naturalHeight || image.height;
  if (!width || !height) return dataUrl;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return dataUrl;
  ctx.drawImage(image, 0, 0, width, height);
  paintScreenMarkup(ctx, width, height, strokes);
  return canvas.toDataURL('image/jpeg', 0.85);
}
