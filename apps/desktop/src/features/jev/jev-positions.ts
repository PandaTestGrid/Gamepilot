/**
 * Jev 画布节点摆位：界面私有记忆（`jev.json` 只存自动化配置，不存 x/y）。
 *
 * 默认按「问题 → 动作 → 停止」三列排；玩家拖过之后按工作流目录记住，切回来还在原位。
 */
import type { JevBlock } from '@/lib/jev/jev-compile';

export interface JevPosition {
  readonly x: number;
  readonly y: number;
}

const STORAGE_PREFIX = 'gamepilot.jev-positions:v1';
const COLUMN_X: Readonly<Record<JevBlock['kind'], number>> = {
  question: 0,
  action: 320,
  stop: 640,
};
const ROW_GAP = 132;

function storageKey(workflowRoot: string): string {
  return `${STORAGE_PREFIX}:${workflowRoot || 'default'}`;
}

/** 新积木的默认落点：按类型分列，同列依次向下。 */
export function defaultJevPositions(blocks: readonly JevBlock[]): Record<string, JevPosition> {
  const rows: Record<JevBlock['kind'], number> = { question: 0, action: 0, stop: 0 };
  const result: Record<string, JevPosition> = {};
  for (const block of blocks) {
    const row = rows[block.kind];
    rows[block.kind] = row + 1;
    result[block.id] = { x: COLUMN_X[block.kind], y: row * ROW_GAP };
  }
  return result;
}

function asPosition(value: unknown): JevPosition | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  const data = value as { x?: unknown; y?: unknown };
  if (typeof data.x !== 'number' || typeof data.y !== 'number') {
    return null;
  }
  return { x: data.x, y: data.y };
}

export function loadJevPositions(workflowRoot: string): Record<string, JevPosition> {
  try {
    const raw = window.localStorage.getItem(storageKey(workflowRoot));
    if (!raw) {
      return {};
    }
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    const result: Record<string, JevPosition> = {};
    for (const [id, value] of Object.entries(parsed)) {
      const position = asPosition(value);
      if (position) {
        result[id] = position;
      }
    }
    return result;
  } catch {
    return {};
  }
}

export function saveJevPositions(
  workflowRoot: string,
  positions: Readonly<Record<string, JevPosition>>,
): void {
  try {
    window.localStorage.setItem(storageKey(workflowRoot), JSON.stringify(positions));
  } catch {
    // 隐私模式/配额满：坐标记不住不影响编辑
  }
}
