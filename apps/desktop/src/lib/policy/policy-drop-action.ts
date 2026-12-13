/**
 * 拖拽松手后的动作判定（纯函数）：
 * - 拖到**能接收子节点的节点**卡片上 → 换父（连接），空的装饰节点还能反过来包住叶子；
 * - 拖到空白处 / 同级叶子附近 → 按左右位置排同级顺序；
 * - 拖到不能收子节点的别的节点上 → 不改结构，给出原因。
 */
import { findPolicyNode, findPolicyParent, policyReparentBlockedReason } from './policy-model';
import { flowNodeAtPoint, type DragTargetNode } from './policy-drag-target';
import { canAcceptChild, policyTypeMeta } from './policy-meta';
import type { PolicyDoc } from './types';

export type PolicyDropAction =
  | { readonly kind: 'reparent'; readonly targetId: string }
  | { readonly kind: 'wrap'; readonly targetId: string }
  | { readonly kind: 'reorder' }
  | { readonly kind: 'invalid'; readonly reason: string };

const REORDER: PolicyDropAction = { kind: 'reorder' };

export function resolvePolicyDrop(
  doc: PolicyDoc,
  nodes: readonly DragTargetNode[],
  point: { readonly x: number; readonly y: number },
  draggedId: string,
): PolicyDropAction {
  const dragged = findPolicyNode(doc, draggedId);
  if (!dragged) {
    return REORDER;
  }
  const hit = flowNodeAtPoint(
    nodes.filter((node) => node.id !== draggedId),
    point,
  );
  const target = hit ? findPolicyNode(doc, hit.id) : null;
  if (!target) {
    return REORDER;
  }
  // 空装饰节点：拖到叶子上 = 把叶子包进来
  if (
    policyTypeMeta(dragged.type).kind === 'decorator' &&
    dragged.children.length === 0 &&
    policyTypeMeta(target.type).kind === 'leaf' &&
    target.id !== doc.root?.id
  ) {
    return { kind: 'wrap', targetId: target.id };
  }
  const reason = policyReparentBlockedReason(doc, draggedId, target.id);
  if (canAcceptChild(target.type, target.children.length) && reason === null) {
    return { kind: 'reparent', targetId: target.id };
  }
  // 同级的另一个节点：允许用落点位置调左右顺序
  const sameParent = (findPolicyParent(doc, draggedId)?.id ?? null) === (findPolicyParent(doc, target.id)?.id ?? null);
  if (sameParent) {
    return REORDER;
  }
  return { kind: 'invalid', reason: reason ?? '这个节点不能接收子节点' };
}
