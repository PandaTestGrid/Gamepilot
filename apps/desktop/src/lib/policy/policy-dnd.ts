/**
 * 左栏节点目录 → 画布节点的拖拽载荷。
 *
 * 用自定义 MIME 区分「从目录拖一个节点类型过来」，和 React Flow 自己的节点拖动互不干扰。
 */
export const POLICY_NODE_DRAG_MIME = 'application/x-gamepilot-policy-node-type';

export function setPolicyDragType(dataTransfer: DataTransfer, type: string): void {
  dataTransfer.setData(POLICY_NODE_DRAG_MIME, type);
  // 有些 WebView 只给 text/plain：再放一份兜底，但读的时候优先自定义 MIME
  dataTransfer.setData('text/plain', type);
  dataTransfer.effectAllowed = 'copy';
}

export function readPolicyDragType(dataTransfer: DataTransfer | null | undefined): string | null {
  if (!dataTransfer) {
    return null;
  }
  const raw = dataTransfer.getData(POLICY_NODE_DRAG_MIME) || dataTransfer.getData('text/plain');
  return raw ? raw.trim() : null;
}
