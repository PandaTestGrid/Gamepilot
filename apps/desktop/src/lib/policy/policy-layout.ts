/**
 * 策略树 → React Flow 节点/边（自上而下的行为树布局）。
 *
 * 参考行为树编辑器的排法：根在顶部居中，子节点在下一层按子树宽度水平铺开，
 * 连线从上往下。坐标是界面私有（见 `policy-positions.ts`），拖拽后以用户位置为准。
 *
 * **布局只依赖结构 + 折叠状态**：运行状态/耗时不参与进来，轮询不会触发重新布局；
 * 状态由画布在布局结果上单独注入（见 `policy-node-data.ts`）。
 */
import { MarkerType, type Edge, type Node } from '@xyflow/react';

import { policyTypeLabel } from './policy-meta';
import type { PolicyDoc, PolicyNode, PolicyNodeRuntime, PolicyNodeStatus } from './types';

export const POLICY_NODE_WIDTH = 184;
export const POLICY_NODE_HEIGHT = 58;
/** 每层之间的垂直间距（测试与画布共用） */
export const POLICY_LEVEL_GAP = 52;
const SIBLING_GAP = 24;

export interface PolicyFlowNodeData extends Record<string, unknown> {
  readonly node: PolicyNode;
  readonly title: string;
  readonly typeLabel: string;
  readonly isRoot: boolean;
  /** 文档里还有子节点（不一定显示：可能被折叠） */
  readonly hasChildren: boolean;
  /** 该节点子树被折叠（子节点与连线都不进布局） */
  readonly collapsed: boolean;
  /** 折叠后隐藏的子孙节点数 */
  readonly hiddenCount: number;
  /** 运行态由画布单独注入（布局不依赖它） */
  readonly status?: PolicyNodeStatus;
  readonly runtime?: PolicyNodeRuntime;
  /** 识别器候选（节点卡里直接选图/录制用） */
  readonly recognizerLabels?: readonly string[];
  /** 运行中/保存中：卡片内的控件只读 */
  readonly locked?: boolean;
  /** 拖拽换父节点时高亮的落点 */
  readonly dropTarget?: boolean;
  /** 键盘选中（卡片里 Enter/Space 触发）；鼠标点击由 React Flow 的 onNodeClick 处理 */
  readonly onSelect?: () => void;
  /** 卡片内直接改参数 */
  readonly onChange?: (params: Record<string, unknown>) => void;
  /** 卡片上的折叠按钮 */
  readonly onToggleCollapse?: () => void;
}

export type PolicyFlowNode = Node<PolicyFlowNodeData, 'policyNode'>;

export interface PolicyFlowLayout {
  readonly nodes: PolicyFlowNode[];
  readonly edges: Edge[];
}

export interface PolicyLayoutOptions {
  /** 被折叠的节点 id：布局跳过它们的子树，连线也隐藏 */
  readonly collapsedIds?: ReadonlySet<string>;
}

/** 子树里的节点总数（含自己），折叠计数用。 */
export function policySubtreeSize(node: PolicyNode): number {
  return node.children.reduce((total, child) => total + policySubtreeSize(child), 1);
}

function hiddenCountOf(node: PolicyNode): number {
  return policySubtreeSize(node) - 1;
}

/** 子树需要的水平宽度（先递归量，再摆放，保证父节点居中；折叠后只占自己一格）。 */
function subtreeWidth(node: PolicyNode, collapsedIds: ReadonlySet<string>): number {
  if (node.children.length === 0 || collapsedIds.has(node.id)) {
    return POLICY_NODE_WIDTH;
  }
  let width = 0;
  node.children.forEach((child, index) => {
    width += subtreeWidth(child, collapsedIds);
    if (index > 0) {
      width += SIBLING_GAP;
    }
  });
  return Math.max(POLICY_NODE_WIDTH, width);
}

/** 估算卡片高度：默认收起只显示标题；展开后的高度由 React Flow 自己量。 */
export function policyNodeHeight(_node: PolicyNode): number {
  return POLICY_NODE_HEIGHT;
}

export function layoutPolicy(doc: PolicyDoc, options: PolicyLayoutOptions = {}): PolicyFlowLayout {
  if (!doc.root) {
    return { nodes: [], edges: [] };
  }
  const collapsedIds = options.collapsedIds ?? new Set<string>();
  const positions = new Map<string, { x: number; y: number }>();

  const place = (node: PolicyNode, left: number, top: number): void => {
    const width = subtreeWidth(node, collapsedIds);
    positions.set(node.id, { x: left + (width - POLICY_NODE_WIDTH) / 2, y: top });
    if (collapsedIds.has(node.id)) {
      return;
    }
    const childrenTop = top + POLICY_NODE_HEIGHT + POLICY_LEVEL_GAP;
    let cursor = left;
    for (const child of node.children) {
      place(child, cursor, childrenTop);
      cursor += subtreeWidth(child, collapsedIds) + SIBLING_GAP;
    }
  };
  place(doc.root, 0, 0);

  const nodes: PolicyFlowNode[] = [];
  const edges: Edge[] = [];
  const collect = (node: PolicyNode, depth: number): void => {
    const collapsed = collapsedIds.has(node.id) && node.children.length > 0;
    nodes.push({
      id: node.id,
      type: 'policyNode' as const,
      position: positions.get(node.id) ?? { x: 0, y: 0 },
      data: {
        node,
        title: node.label.trim() || policyTypeLabel(node.type),
        typeLabel: policyTypeLabel(node.type),
        isRoot: depth === 0,
        hasChildren: node.children.length > 0,
        collapsed,
        hiddenCount: collapsed ? hiddenCountOf(node) : 0,
      },
    });
    if (collapsed) {
      return;
    }
    for (const child of node.children) {
      edges.push({
        id: `${node.id}->${child.id}`,
        source: node.id,
        target: child.id,
        type: 'smoothstep',
        markerEnd: { type: MarkerType.ArrowClosed, width: 12, height: 12 },
        style: { stroke: 'var(--border-strong, var(--border))' },
      });
      collect(child, depth + 1);
    }
  };
  collect(doc.root, 0);

  return { nodes, edges };
}
