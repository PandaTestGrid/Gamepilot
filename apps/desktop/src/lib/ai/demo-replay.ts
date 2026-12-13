/**
 * 把录下来的动作重放到设备（只重放按键，不重放镜头/鼠标）。
 *
 * 录到的每帧是「那一刻按住的键」，相邻帧相同的键会合并成一次长按；
 * 因为引擎单个计划有时长上限，按时间切成多段依次执行，段与段之间会松手一次。
 */
import { parseAction } from '@/lib/ai/gamescaling';
import { describeToken } from '@/lib/ai/demo-action-labels';
import type { KeyboardEventStep } from '@/lib/ai/gamescaling';
import type { KeyBinding } from '@/stores/gameProfile.store';

/** 与录制采样间隔一致。 */
export const REPLAY_STEP_MS = 200;
/** 单段最长时间：引擎计划 atMs 上限 10000，留余量。 */
const MAX_CHUNK_MS = 8_000;

/** 一帧动作 → 该帧按住的映射键（移动键 + 已映射动作键）。 */
export function sampleKeys(action: string, buttons: readonly KeyBinding[]): string[] {
  const keys: string[] = [];
  for (const group of parseAction(action).steps) {
    for (const token of group) {
      const described = describeToken(token, buttons);
      if (described?.key && !keys.includes(described.key)) keys.push(described.key);
    }
  }
  return keys;
}

export interface ReplayChunk {
  readonly events: KeyboardEventStep[];
  /** 原始采样序列中的位置；纯无输入段被跳过后仍保留偏移。 */
  readonly sampleOffset: number;
  readonly sampleCount: number;
}

/** 采样序列 → 带原始采样位置的事件段（每段结束时松开全部键）。 */
export function buildReplayPlan(
  actions: readonly string[],
  buttons: readonly KeyBinding[],
  stepMs = REPLAY_STEP_MS,
): ReplayChunk[] {
  const maxSamples = Math.max(1, Math.floor(MAX_CHUNK_MS / stepMs));
  const chunks: ReplayChunk[] = [];
  for (let start = 0; start < actions.length; start += maxSamples) {
    const slice = actions.slice(start, start + maxSamples);
    const events: KeyboardEventStep[] = [];
    let pressed = new Set<string>();
    slice.forEach((action, index) => {
      const atMs = index * stepMs;
      const desired = new Set(sampleKeys(action, buttons));
      for (const key of pressed) {
        if (!desired.has(key)) events.push({ atMs, phase: 'up', key });
      }
      for (const key of desired) {
        if (!pressed.has(key)) events.push({ atMs, phase: 'down', key });
      }
      pressed = desired;
    });
    // 段末必须松开，否则下一段的 down 会被当成重复按下。
    const endMs = slice.length * stepMs;
    for (const key of pressed) events.push({ atMs: endMs, phase: 'up', key });
    if (events.length) chunks.push({ events, sampleOffset: start, sampleCount: slice.length });
  }
  return chunks;
}

/** 兼容既有调用方：只返回可执行事件，不增加空输入段。 */
export function buildReplayChunks(
  actions: readonly string[],
  buttons: readonly KeyBinding[],
  stepMs = REPLAY_STEP_MS,
): KeyboardEventStep[][] {
  return buildReplayPlan(actions, buttons, stepMs).map((chunk) => chunk.events);
}
