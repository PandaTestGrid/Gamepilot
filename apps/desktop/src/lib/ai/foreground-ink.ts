/**
 * Bridges AI overlay instructions to the screen ink store. Target windows are captured
 * as a client-area frame; their screen rect comes from the frame/target RPC and is
 * converted to the overlay's local CSS pixels (primary display, below the top inset).
 */
import { devicePlatform } from './live-device-tools';
import {
  AI_INK_TOP_INSET,
  buildAiInkMarks,
  type AiInkInstruction,
  type AiInkRect,
  type AiInkShape,
} from '@/lib/voice/ai-ink';
import { useAiInkStore } from '@/stores/aiInk.store';
import { useDeviceStore } from '@/stores/device.store';

const targetRects = new Map<string, AiInkRect>();
let userInkClearer: (() => void) | null = null;

const MAX_TOOL_ARGS = 24_000;

export function recordForegroundTarget(deviceId: string, target: unknown): void {
  if (!deviceId || !target || typeof target !== 'object') return;
  const value = target as Record<string, unknown>;
  const x = value.x;
  const y = value.y;
  const width = value.width;
  const height = value.height;
  if (![x, y, width, height].every((item) => typeof item === 'number' && Number.isFinite(item))) return;
  if ((width as number) <= 0 || (height as number) <= 0) return;
  targetRects.set(deviceId, { x: x as number, y: y as number, width: width as number, height: height as number });
}

export function foregroundTarget(deviceId: string): AiInkRect | null {
  return targetRects.get(deviceId) ?? null;
}

/** AI `clear` also clears the user's on-screen strokes through the bridge's clearer. */
export function setUserInkClearer(clear: (() => void) | null): void {
  userInkClearer = clear;
}

export function resetForegroundInkState(): void {
  targetRects.clear();
  userInkClearer = null;
}

function logicalTarget(deviceId: string, target: AiInkRect): AiInkRect {
  const device = useDeviceStore.getState().devices.find((item) => item.id === deviceId);
  if (devicePlatform(device) === 'windows') {
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    return { x: target.x / dpr, y: target.y / dpr, width: target.width / dpr, height: target.height / dpr };
  }
  return target;
}

function unit(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(`${label} 必须是 0 到 1 的归一化数字`);
  }
  return value;
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function parseShape(value: unknown): AiInkShape {
  if (value === 'pen' || value === 'marker' || value === 'circle' || value === 'ellipse' || value === 'label' || value === 'clear') {
    return value;
  }
  throw new Error('shape 必须是 pen、marker、circle、ellipse、label 或 clear');
}

function parsePoints(value: unknown): [number, number][] {
  if (!Array.isArray(value) || value.length < 1) throw new Error('points 必须是 1 到 80 个 [x,y] 坐标');
  if (value.every((item) => typeof item === 'number')) {
    // Some models flatten the point list to [x1, y1, x2, y2, ...]; accept both forms.
    if (value.length % 2 !== 0 || value.length > 160) throw new Error('扁平 points 必须是 2 到 160 个坐标值');
    const pairs: [number, number][] = [];
    for (let index = 0; index < value.length; index += 2) {
      pairs.push([unit(value[index], `points[${index}]`), unit(value[index + 1], `points[${index + 1}]`)]);
    }
    return pairs;
  }
  if (value.length > 80) throw new Error('points 必须是 1 到 80 个 [x,y] 坐标');
  return value.map((pair, index) => {
    if (!Array.isArray(pair) || pair.length < 2) throw new Error(`points[${index}] 必须是 [x,y]`);
    return [unit(pair[0], `points[${index}].x`), unit(pair[1], `points[${index}].y`)];
  });
}

/** Validate the realtime `draw_on_screen` tool arguments (all coordinates normalized 0..1). */
export function parseInkToolArgs(argsJson: string): AiInkInstruction {
  if (argsJson.length > MAX_TOOL_ARGS) throw new Error('标注参数过长');
  const parsed: unknown = JSON.parse(argsJson || '{}');
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('标注参数必须是对象');
  const args = parsed as Record<string, unknown>;
  const shape = parseShape(args.shape);
  const color = typeof args.color === 'string' ? args.color : undefined;
  const width = optionalNumber(args.width);
  const ttlMs = optionalNumber(args.ttlMs);
  const bg = typeof args.bg === 'boolean' ? args.bg : undefined;
  if (shape === 'clear') return { shape };
  if (shape === 'pen' || shape === 'marker') {
    return { shape, ...(color ? { color } : {}), ...(width !== undefined ? { width } : {}), ...(ttlMs !== undefined ? { ttlMs } : {}), points: parsePoints(args.points) };
  }
  if (shape === 'circle') {
    return { shape, ...(color ? { color } : {}), ...(width !== undefined ? { width } : {}), ...(ttlMs !== undefined ? { ttlMs } : {}),
      cx: unit(args.cx, 'cx'), cy: unit(args.cy, 'cy'), r: unit(args.r, 'r') };
  }
  if (shape === 'ellipse') {
    const angle = optionalNumber(args.angle) ?? 0;
    if (Math.abs(angle) > 360) throw new Error('angle 必须在 -360 到 360 度之间');
    return { shape, ...(color ? { color } : {}), ...(width !== undefined ? { width } : {}), ...(ttlMs !== undefined ? { ttlMs } : {}),
      cx: unit(args.cx, 'cx'), cy: unit(args.cy, 'cy'), rx: unit(args.rx, 'rx'), ry: unit(args.ry, 'ry'), angle };
  }
  const text = typeof args.text === 'string' ? args.text.trim() : '';
  if (!text) throw new Error('label 需要非空 text');
  if (text.length > 80) throw new Error('label 文字最多 80 字');
  return { shape, ...(color ? { color } : {}), ...(ttlMs !== undefined ? { ttlMs } : {}), ...(bg !== undefined ? { bg } : {}),
    x: unit(args.x, 'x'), y: unit(args.y, 'y'), text };
}

export interface InkApplyResult {
  readonly ok: boolean;
  readonly message?: string;
  readonly marks?: number;
}

export function applyForegroundInk(deviceId: string | undefined, instruction: AiInkInstruction): InkApplyResult {
  if (instruction.shape === 'clear') {
    useAiInkStore.getState().clear();
    userInkClearer?.();
    return { ok: true };
  }
  const id = deviceId || useDeviceStore.getState().activeId;
  if (!id) return { ok: false, message: '没有活动窗口，无法标注' };
  const raw = targetRects.get(id);
  if (!raw) return { ok: false, message: '当前画面缺少窗口位置信息，无法在屏幕上标注' };
  const marks = buildAiInkMarks(instruction, logicalTarget(id, raw), { top: AI_INK_TOP_INSET });
  if (!marks.length) return { ok: false, message: '标注参数无效或文字为空' };
  useAiInkStore.getState().addMarks(marks);
  return { ok: true, marks: marks.length };
}

/** Execute an already-normalized instruction and return JSON tool content. */
export function runForegroundInkInstruction(deviceId: string | undefined, instruction: AiInkInstruction): string {
  try {
    const result = applyForegroundInk(deviceId, instruction);
    if (!result.ok) return JSON.stringify({ status: 'error', message: result.message ?? '标注失败' });
    return JSON.stringify({ status: 'ok', shape: instruction.shape, ...(result.marks ? { marks: result.marks } : {}) });
  } catch (error) {
    return JSON.stringify({ status: 'error', message: error instanceof Error ? error.message : String(error) });
  }
}

/** Tool handler used by realtime foreground sessions; returns JSON tool content. */
export function runForegroundInkTool(deviceId: string | undefined, argsJson: string): string {
  try {
    return runForegroundInkInstruction(deviceId, parseInkToolArgs(argsJson));
  } catch (error) {
    return JSON.stringify({ status: 'error', message: error instanceof Error ? error.message : String(error) });
  }
}
