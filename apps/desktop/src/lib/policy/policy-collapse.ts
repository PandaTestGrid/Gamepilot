/**
 * 策略画布折叠状态：**界面私有**，按工作流目录记在 localStorage。
 *
 * 只存节点 id 集合；节点被删/换树后读出来也没关系（布局只关心树里存在的 id）。
 */
import type { PolicyNode } from './types';

const STORAGE_PREFIX = 'gamepilot.policy-collapsed:v1';

function storageKey(workflowRoot: string): string {
  return `${STORAGE_PREFIX}:${workflowRoot || 'default'}`;
}

/** 读折叠集合；坏数据当没有。 */
export function loadPolicyCollapsed(workflowRoot: string): Set<string> {
  try {
    const raw = window.localStorage.getItem(storageKey(workflowRoot));
    if (!raw) {
      return new Set();
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return new Set();
    }
    return new Set(parsed.filter((item): item is string => typeof item === 'string' && item.length > 0));
  } catch {
    return new Set();
  }
}

export function savePolicyCollapsed(workflowRoot: string, ids: ReadonlySet<string>): void {
  try {
    window.localStorage.setItem(storageKey(workflowRoot), JSON.stringify([...ids]));
  } catch {
    // 隐私模式/配额满：折叠状态记不住就算了，不能影响编辑
  }
}

/** 折叠/展开一个节点 id。 */
export function togglePolicyCollapsed(
  current: ReadonlySet<string>,
  id: string,
): Set<string> {
  const next = new Set(current);
  if (next.has(id)) {
    next.delete(id);
  } else {
    next.add(id);
  }
  return next;
}

/** 只保留树里还存在的节点（删节点后不留下废折叠 id）。 */
export function prunePolicyCollapsed(
  collapsed: ReadonlySet<string>,
  nodes: readonly PolicyNode[],
): Set<string> {
  const ids = new Set<string>();
  const walk = (node: PolicyNode): void => {
    ids.add(node.id);
    node.children.forEach(walk);
  };
  nodes.forEach(walk);
  const next = new Set<string>();
  for (const id of collapsed) {
    if (ids.has(id)) {
      next.add(id);
    }
  }
  return next;
}
