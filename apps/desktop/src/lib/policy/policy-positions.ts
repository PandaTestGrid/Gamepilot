/**
 * 策略画布节点坐标：**界面私有**（引擎只存树结构，不存 x/y）。
 *
 * 与步骤链的 `lib/node-positions` 同思路，但用独立前缀，避免两套画布的节点 id
 * 混在同一份 localStorage 里；按工作流目录记忆。
 */
import type { PolicyNode } from './types';

export interface PolicyPosition {
  readonly x: number;
  readonly y: number;
}

const STORAGE_PREFIX = 'gamepilot.policy-positions';
/**
 * 布局版本：v1 是左右缩进，v2 改为自上而下。旧坐标在 v2 布局里会全部错位，
 * 所以换一个 key 让它自然失效；用户打开旧工作流会直接看到新的上向下布局。
 */
const LAYOUT_VERSION = 'v2';

function storageKey(workflowRoot: string): string {
  return `${STORAGE_PREFIX}:${LAYOUT_VERSION}:${workflowRoot || 'default'}`;
}

function legacyStorageKey(workflowRoot: string): string {
  return `${STORAGE_PREFIX}:${workflowRoot || 'default'}`;
}

function asPosition(value: unknown): PolicyPosition | null {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const data = value as { x?: unknown; y?: unknown };
  if (typeof data.x !== 'number' || typeof data.y !== 'number') {
    return null;
  }
  return { x: data.x, y: data.y };
}

/** 读一份摆位；坏数据当没有（存储坏了不该让画布挂掉）。 */
export function loadPolicyPositions(workflowRoot: string): Record<string, PolicyPosition> {
  try {
    const raw = window.localStorage.getItem(storageKey(workflowRoot));
    if (!raw) {
      return {};
    }
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    const result: Record<string, PolicyPosition> = {};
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

export function savePolicyPositions(
  workflowRoot: string,
  positions: Readonly<Record<string, PolicyPosition>>,
): void {
  try {
    window.localStorage.setItem(storageKey(workflowRoot), JSON.stringify(positions));
  } catch {
    // 隐私模式/配额满：坐标记不住就算了，不能影响编辑
  }
}

export function clearPolicyPositions(workflowRoot: string): void {
  try {
    window.localStorage.removeItem(storageKey(workflowRoot));
    window.localStorage.removeItem(legacyStorageKey(workflowRoot));
  } catch {
    // 同上
  }
}

/** 拖拽期间的摆位落盘器：节流写 localStorage，松手/卸载时 flush。 */
export interface PolicyPositionWriter {
  /** 记下最新摆位；节流窗口内的多次调用只写最后一次 */
  readonly schedule: (positions: Readonly<Record<string, PolicyPosition>>) => void;
  /** 立即写盘（拖拽结束/卸载） */
  readonly flush: () => void;
  /** 放弃还没写的内容 */
  readonly cancel: () => void;
}

export function createPolicyPositionWriter(
  workflowRoot: string,
  delayMs = 250,
): PolicyPositionWriter {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: Readonly<Record<string, PolicyPosition>> | null = null;
  const write = (): void => {
    if (pending) {
      savePolicyPositions(workflowRoot, pending);
      pending = null;
    }
  };
  return {
    schedule: (positions) => {
      pending = positions;
      if (timer) {
        return;
      }
      timer = setTimeout(() => {
        timer = null;
        write();
      }, delayMs);
    },
    flush: () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      write();
    },
    cancel: () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      pending = null;
    },
  };
}

/** 只保留树里还存在的节点（删节点后不留下废坐标）。 */
export function prunePolicyPositions(
  positions: Readonly<Record<string, PolicyPosition>>,
  nodes: readonly PolicyNode[],
): Record<string, PolicyPosition> {
  const ids = new Set<string>();
  const walk = (node: PolicyNode): void => {
    ids.add(node.id);
    node.children.forEach(walk);
  };
  nodes.forEach(walk);
  const result: Record<string, PolicyPosition> = {};
  for (const [id, position] of Object.entries(positions)) {
    if (ids.has(id)) {
      result[id] = position;
    }
  }
  return result;
}
