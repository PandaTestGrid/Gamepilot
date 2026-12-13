/**
 * 运行态 → 画布节点数据的单独注入。
 *
 * 布局只算结构，状态/耗时在这里叠加：轮询时只有状态真的变化的节点会换对象，
 * 其余节点保持原引用，配合节点卡的 `React.memo` 避免整棵树重渲染。
 */
import type { PolicyFlowNode } from './policy-layout';
import type { PolicyNodeRuntime, PolicyRuntimeMap, PolicyStatusMap } from './types';

/** 空闲节点的共享常量（引用稳定，避免每次轮询新建对象）。 */
export const POLICY_IDLE_RUNTIME: PolicyNodeRuntime = Object.freeze({
  status: 'idle' as const,
  ms: 0,
  totalMs: 0,
  error: null,
});

/** 单个节点的运行态：状态 map 优先，其次快照里的 status；空状态是 idle。 */
export function policyRuntimeFor(
  id: string,
  statusById: PolicyStatusMap,
  runtimeById: PolicyRuntimeMap,
): PolicyNodeRuntime {
  const runtime = runtimeById[id];
  const status = statusById[id] ?? runtime?.status;
  if (!runtime) {
    return !status || status === 'idle' ? POLICY_IDLE_RUNTIME : { status, ms: 0, totalMs: 0, error: null };
  }
  return {
    status: status ?? runtime.status,
    ms: runtime.ms,
    totalMs: runtime.totalMs,
    error: runtime.error,
  };
}

export function samePolicyRuntime(
  left: PolicyNodeRuntime | undefined,
  right: PolicyNodeRuntime,
): boolean {
  return (
    left !== undefined &&
    left.status === right.status &&
    left.ms === right.ms &&
    left.totalMs === right.totalMs &&
    left.error === right.error
  );
}

export interface PolicyNodeViewPatch {
  readonly status: PolicyNodeRuntime['status'];
  readonly runtime: PolicyNodeRuntime;
  readonly selected: boolean;
  readonly locked: boolean;
  readonly dropTarget?: boolean;
}

/** 把运行态/选中/锁定/落点写进节点；全部没变时返回原对象（引用相等）。 */
export function withPolicyNodeView(node: PolicyFlowNode, patch: PolicyNodeViewPatch): PolicyFlowNode {
  const data = node.data;
  const runtime = samePolicyRuntime(data.runtime, patch.runtime) ? data.runtime : patch.runtime;
  const dropTarget = patch.dropTarget ?? false;
  if (
    data.status === patch.status &&
    data.runtime === runtime &&
    data.locked === patch.locked &&
    node.selected === patch.selected &&
    (data.dropTarget ?? false) === dropTarget
  ) {
    return node;
  }
  return {
    ...node,
    selected: patch.selected,
    data: { ...data, status: patch.status, runtime, locked: patch.locked, dropTarget },
  };
}

/** 批量同步：没有任何节点变化时返回原数组。 */
export function syncPolicyFlowNodes(
  nodes: readonly PolicyFlowNode[],
  resolve: (id: string) => PolicyNodeViewPatch,
): readonly PolicyFlowNode[] {
  let changed = false;
  const next = nodes.map((node) => {
    const synced = withPolicyNodeView(node, resolve(node.id));
    if (synced !== node) {
      changed = true;
    }
    return synced;
  });
  return changed ? next : nodes;
}
