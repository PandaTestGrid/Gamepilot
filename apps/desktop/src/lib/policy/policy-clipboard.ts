/**
 * 策略子树克隆与粘贴（编辑器内剪贴板，不落盘）。
 *
 * - 复制：深拷贝（参数也不共享引用），剪贴板里的 id 保持原样；
 * - 粘贴：再深拷贝一次并给每个节点生成新 id，避免同一棵树里 id 重复；
 * - 粘贴目标：组合节点随时可收；修饰节点只要还没子节点；叶子不行；空策略粘成根。
 */
import { canAcceptChild, clonePolicyParams, newPolicyNodeId, policyTypeLabel } from './policy-meta';
import { findPolicyNode, insertPolicyChild } from './policy-model';
import type { PolicyDoc, PolicyNode } from './types';

export interface PolicyCopyResult {
  readonly node: PolicyNode | null;
  readonly error: string | null;
}

export interface PolicyPasteResult {
  readonly doc: PolicyDoc;
  readonly nodeId: string | null;
  readonly pasted: boolean;
  readonly error: string | null;
}

/** 深拷贝一棵子树（id 可重生成；默认保留每个节点自己的 id 供剪贴板快照使用）。 */
export function clonePolicySubtree(
  node: PolicyNode,
  nextId?: () => string,
): PolicyNode {
  return {
    id: nextId ? nextId() : node.id,
    type: node.type,
    label: node.label,
    claim: [...node.claim],
    params: clonePolicyParams(node.params),
    children: node.children.map((child) => clonePolicySubtree(child, nextId)),
  };
}

/** 复制到编辑器内剪贴板：找不到节点时返回原因，剪贴板不变。 */
export function copyPolicySubtree(doc: PolicyDoc, id: string): PolicyCopyResult {
  const node = findPolicyNode(doc, id);
  if (!node) {
    return { node: null, error: doc.root ? `找不到节点：${id}` : '策略树为空' };
  }
  return { node: clonePolicySubtree(node), error: null };
}

/**
 * 粘贴到 `parentId` 下的拦截原因；null = 可以粘。
 * 空策略没有父节点，粘贴节点直接成为根（`parentId` 忽略）。
 */
export function policyPasteBlockedReason(
  doc: PolicyDoc,
  clipboard: PolicyNode | null,
  parentId: string | null,
): string | null {
  if (!clipboard) {
    return '剪贴板为空';
  }
  if (!doc.root) {
    return null;
  }
  if (!parentId) {
    return '先选择一个父节点';
  }
  const parent = findPolicyNode(doc, parentId);
  if (!parent) {
    return `找不到父节点：${parentId}`;
  }
  if (!canAcceptChild(parent.type, parent.children.length)) {
    return `「${policyTypeLabel(parent.type)}」不能再加子节点`;
  }
  return null;
}

/** 把剪贴板子树粘贴为 `parentId` 的子节点（全部生成新 id）。 */
export function pastePolicySubtree(
  doc: PolicyDoc,
  clipboard: PolicyNode | null,
  parentId: string | null,
): PolicyPasteResult {
  const blocked = policyPasteBlockedReason(doc, clipboard, parentId);
  if (blocked || !clipboard) {
    return { doc, nodeId: null, pasted: false, error: blocked ?? '剪贴板为空' };
  }
  const pasted = clonePolicySubtree(clipboard, newPolicyNodeId);
  if (!doc.root) {
    return { doc: { ...doc, root: pasted }, nodeId: pasted.id, pasted: true, error: null };
  }
  if (!parentId) {
    return { doc, nodeId: null, pasted: false, error: '先选择一个父节点' };
  }
  return {
    doc: { ...doc, root: insertPolicyChild(doc.root, parentId, pasted) },
    nodeId: pasted.id,
    pasted: true,
    error: null,
  };
}
