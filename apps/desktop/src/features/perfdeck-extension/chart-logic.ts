/** Pure helpers for the perf charts: zoom window, y range, value/time formatting, nearest point. */

export type XRange = readonly [number, number];

/** 缩放窗口；follow=true 表示右端贴着最新数据，采集中窗口会跟着滑动。 */
export interface ZoomState {
  readonly min: number;
  readonly max: number;
  readonly follow: boolean;
}

/** 窗口最短 2 秒：再小横轴刻度（整秒）就没有意义了。 */
export const MIN_SPAN = 2;
const FOLLOW_EPSILON = 0.5;

export function seriesDomain(series: readonly { points: readonly (readonly [number, number])[] }[]): XRange | null {
  let min = Infinity;
  let max = -Infinity;
  for (const item of series) {
    for (const [x] of item.points) {
      if (x < min) min = x;
      if (x > max) max = x;
    }
  }
  return Number.isFinite(min) && Number.isFinite(max) ? [min, max] : null;
}

export function mergeDomains(domains: readonly (XRange | null)[]): XRange | null {
  let min = Infinity;
  let max = -Infinity;
  for (const domain of domains) {
    if (!domain) continue;
    min = Math.min(min, domain[0]);
    max = Math.max(max, domain[1]);
  }
  return Number.isFinite(min) ? [min, max] : null;
}

export function effectiveRange(zoom: ZoomState | null, domain: XRange | null): XRange | null {
  if (!zoom || !domain) return null;
  const [start, end] = domain;
  if (end - start < MIN_SPAN) return null;
  if (zoom.follow) {
    const width = Math.min(zoom.max - zoom.min, end - start);
    return width >= MIN_SPAN ? [end - width, end] : null;
  }
  const min = Math.max(start, zoom.min);
  const max = Math.min(end, zoom.max);
  return max - min >= MIN_SPAN ? [min, max] : null;
}

export function toZoom(range: XRange, domain: XRange): ZoomState | null {
  const [start, end] = domain;
  const min = Math.max(start, range[0]);
  const max = Math.min(end, range[1]);
  if (max - min < MIN_SPAN) return null;
  // 整段都选中等于没缩放。
  if (min <= start + FOLLOW_EPSILON && max >= end - FOLLOW_EPSILON) return null;
  return { min, max, follow: max >= end - FOLLOW_EPSILON };
}

export type DragMode = 'left' | 'right' | 'move';

const clamp = (value: number, low: number, high: number): number => Math.min(Math.max(value, low), Math.max(low, high));

export function dragRange(mode: DragMode, start: XRange, delta: number, domain: XRange): XRange {
  const [d0, d1] = domain;
  if (mode === 'left') return [clamp(start[0] + delta, d0, start[1] - MIN_SPAN), start[1]];
  if (mode === 'right') return [start[0], clamp(start[1] + delta, start[0] + MIN_SPAN, d1)];
  const width = start[1] - start[0];
  const min = clamp(start[0] + delta, d0, d1 - width);
  return [min, min + width];
}

/** 以 center 为中心的窗口（点击滑轨空白处）。 */
export function centerRange(current: XRange, center: number, domain: XRange): XRange {
  const width = current[1] - current[0];
  const min = clamp(center - width / 2, domain[0], domain[1] - width);
  return [min, min + width];
}

/** 下限落在 0 时多留一点底边：曲线贴 0 时不会压在横轴上，也不会盖住时间刻度。 */
const HEADROOM = 0.05;

/**
 * 纵轴范围：贴着可见数据，不再强制从 0 起。
 * 数据都靠近 0（或最小值不到最大值的 35%）时才把下限落到 0，避免曲线被压成一条线。
 */
export function yRange(min: number | null | undefined, max: number | null | undefined): [number, number] {
  if (min == null || max == null || !Number.isFinite(min) || !Number.isFinite(max)) return [-HEADROOM, 1];
  if (min === max) {
    const pad = Math.max(Math.abs(max) * 0.1, 1);
    const low = min - pad;
    const high = max + pad;
    return [min >= 0 && low < 0 ? -high * HEADROOM : low, high];
  }
  const pad = (max - min) * 0.12;
  let low = min - pad;
  const high = max + pad;
  if (min >= 0 && (low < 0 || min <= max * 0.35)) low = 0;
  return [low === 0 ? -high * HEADROOM : low, high];
}

/** 浮层里的读数：大数用千分位保留全部精度（内存 KB 这类数 459k 会掩盖变化）。 */
export function formatValue(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  if (abs >= 1e4) return Math.round(value).toLocaleString('en-US');
  if (abs >= 100) return String(Math.round(value));
  if (abs >= 10) return String(Number(value.toFixed(1)));
  return String(Number(value.toFixed(2)));
}

/**
 * 纵轴刻度：按刻度间距决定小数位，保证相邻刻度读出来不一样（459.0k / 459.5k，而不是三个 459k）。
 */
export function formatAxisValues(splits: readonly (number | null)[]): string[] {
  const finite = splits.filter((value): value is number => value != null && Number.isFinite(value));
  if (!finite.length) return splits.map(() => '');
  const peak = Math.max(...finite.map((value) => Math.abs(value)));
  const [divisor, suffix] = peak >= 1e6 ? [1e6, 'M'] : peak >= 1e4 ? [1e3, 'k'] : [1, ''];
  // 取能把全部刻度原样读出来的最少小数位（最多 3 位）。
  let decimals = 3;
  for (let digits = 0; digits <= 3; digits += 1) {
    const exact = finite.every((value) => {
      const scaled = value / divisor;
      return Math.abs(Number(scaled.toFixed(digits)) - scaled) < 1e-9 * Math.max(1, Math.abs(scaled));
    });
    if (exact) {
      decimals = digits;
      break;
    }
  }
  return splits.map((value) => (value == null ? '' : `${(value / divisor).toFixed(decimals)}${suffix}`));
}

export function formatTime(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  const minutes = Math.floor(whole / 60);
  const rest = String(whole % 60).padStart(2, '0');
  if (minutes >= 60) return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}:${rest}`;
  return `${minutes}:${rest}`;
}

/** 最靠近 x 的点（points 按 x 升序）；空数组返回 null。 */
export function nearestPoint(
  points: readonly (readonly [number, number])[],
  x: number,
): readonly [number, number] | null {
  if (!points.length) return null;
  let low = 0;
  let high = points.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (points[mid]![0] < x) low = mid + 1;
    else high = mid;
  }
  const after = points[low]!;
  const before = points[low - 1];
  if (!before) return after;
  return x - before[0] <= after[0] - x ? before : after;
}

/**
 * 按像素抽稀：保留每个桶里的最小值和最大值（尖峰不会丢），点数降到约 `maxPoints`。
 * 曲线渲染用它，tooltip 仍用原始点，所以读数精度不受影响。
 */
export function decimatePoints(
  points: readonly (readonly [number, number])[],
  range: XRange,
  maxPoints = 2000,
): [number, number][] {
  const inside = points.filter(([x]) => x >= range[0] && x <= range[1]);
  if (inside.length <= maxPoints) return inside.map(([x, y]) => [x, y]);
  const buckets = Math.max(1, Math.floor((maxPoints - 2) / 2));
  const span = Math.max(range[1] - range[0], Number.EPSILON);
  const size = span / buckets;
  const out: [number, number][] = [[inside[0]![0], inside[0]![1]]];
  let low: [number, number] | null = null;
  let high: [number, number] | null = null;
  let index = -1;
  for (const [x, y] of inside.slice(1)) {
    const bucket = Math.min(buckets - 1, Math.floor((x - range[0]) / size));
    if (bucket !== index) {
      if (low && high) {
        out.push(low[0] <= high[0] ? low : high);
        if (low[0] !== high[0]) out.push(low[0] <= high[0] ? high : low);
      }
      low = high = [x, y];
      index = bucket;
      continue;
    }
    if (low === null || high === null) continue;
    if (y < low[1]) low = [x, y];
    if (y > high[1]) high = [x, y];
  }
  if (low && high) {
    out.push(low[0] <= high[0] ? low : high);
    if (low[0] !== high[0]) out.push(low[0] <= high[0] ? high : low);
  }
  const last = inside.at(-1)!;
  if (out.at(-1)?.[0] !== last[0]) out.push([last[0], last[1]]);
  return out;
}
