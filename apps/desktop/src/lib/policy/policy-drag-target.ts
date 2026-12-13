/**
 * 拖拽落点判定（纯函数，便于测试）：
 * 用**鼠标落点**命中画布上的节点。
 *
 * - 落在同一个父节点的兄弟上：同级排序（左/右位置决定先后）；
 * - 落在能接收子节点的其它节点上：换父（拖动即连接）；
 * - 叶子 / 会成环 / 结构不允许：不可落。
 */
import { findPolicyNode, findPolicyParent, policyReparentBlockedReason } from './policy-model';
import { POLICY_NODE_HEIGHT, POLICY_NODE_WIDTH } from './policy-layout';
import type { PolicyDoc } from './types';

export interface DragTargetNode {
  readonly id: string;
  readonly position: { readonly x: number; readonly y: number };
  readonly measured?: { readonly width?: number; readonly height?: number } | null;
}

export interface DragTarget {
  readonly targetId: string;
  /** sibling = 同级排序；reparent = 换父（连接） */
  readonly kind: 'sibling' | 'reparent';
}

const HIT_MARGIN = 6;

/** 鼠标落点命中的节点（后画的优先）。 */
export function flowNodeAtPoint(
  nodes: readonly DragTargetNode[],
  point: { readonly x: number; readonly y: number },
): DragTargetNode | null {
  for (let index = nodes.length - 1; index >= 0; index -= 1) {
    const node = nodes[index];
    if (!node) {
      continue;
    }
    const width = node.measured?.width ?? POLICY_NODE_WIDTH;
    const height = node.measured?.height ?? POLICY_NODE_HEIGHT;
    if (
      point.x >= node.position.x - HIT_MARGIN &&
      point.x <= node.position.x + width + HIT_MARGIN &&
      point.y >= node.position.y - HIT_MARGIN &&
      point.y <= node.position.y + height + HIT_MARGIN
    ) {
      return node;
    }
  }
  return null;
}

/** 拖拽落点 → 目标节点 + 类型；没有合法落点返回 null。 */
export function policyDragTargetAt(
  doc: PolicyDoc,
  nodes: readonly DragTargetNode[],
  point: { readonly x: number; readonly y: number },
  draggedId: string,
): DragTarget | null {
  const hit = flowNodeAtPoint(
    nodes.filter((node) => node.id !== draggedId),
    point,
  );
  if (!hit) {
    return null;
  }
  const draggedParentId = findPolicyParent(doc, draggedId)?.id ?? null;
  const targetParentId = findPolicyParent(doc, hit.id)?.id ?? null;
  if (draggedParentId !== null && targetParentId === draggedParentId) {
    return { targetId: hit.id, kind: 'sibling' };
  }
  if (!findPolicyNode(doc, hit.id)) {
    return null;
  }
  if (policyReparentBlockedReason(doc, draggedId, hit.id) !== null) {
    return null;
  }
  return { targetId: hit.id, kind: 'reparent' };
}
