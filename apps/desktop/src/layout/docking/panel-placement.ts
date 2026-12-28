/**
 * 面板隐藏后重新显示时的「回到原位」记忆。
 *
 * DockWorkspace 隐藏面板的做法是把它从 dockview 里移除；重新显示时，如果
 * 直接 addPanel，Dockview 会把它追加到当前活动组右侧。这里在移除前从当前
 * 网格树里算出它原来的位置（同组的另一个标签，或相邻组以及方向、尺寸），
 * 重新显示时当作 addPanel 的锚点，这样隐藏再打开不会跑到右边。
 *
 * 纯计算，不碰 React 和 Dockview 实例。
 */
import type { SerializedDockview } from 'dockview-react';

export type PlacementDirection = 'left' | 'right' | 'above' | 'below' | 'within';

export interface PanelPlacement {
  /** 重新显示时相对它插入；锚点面板那时不可见时丢弃这份记忆。 */
  readonly referencePanel: string;
  readonly direction: PlacementDirection;
  /** 原位置沿分割方向的尺寸；恢复成同组标签时没有尺寸。 */
  readonly size?: { readonly width?: number; readonly height?: number };
}

type Orientation = 'HORIZONTAL' | 'VERTICAL';

interface GridLeaf {
  readonly groupId: string;
  readonly views: readonly string[];
  readonly activeView?: string;
}

interface GridBranch {
  readonly orientation: Orientation;
  readonly children: readonly GridNode[];
}

type GridNode = { readonly leaf: GridLeaf } | { readonly branch: GridBranch };

/** 从根到叶经过的每个分支：该分支的排列方向和叶所在的兄弟位置。 */
interface SiblingStep {
  readonly orientation: Orientation;
  readonly index: number;
  readonly siblings: readonly GridNode[];
}

interface LocatedLeaf {
  readonly leaf: GridLeaf;
  readonly steps: readonly SiblingStep[];
}

const orthogonal = (orientation: Orientation): Orientation =>
  orientation === 'HORIZONTAL' ? 'VERTICAL' : 'HORIZONTAL';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 解析 Dockview 序列化的网格树。
 *
 * `parentSplit` 是包住这个节点的父分支的排列方向：节点自身的尺寸沿父分支
 * 方向量，节点若是分支，它自己的子节点就按垂直方向交替排列。根节点外面
 * 没有父分支，按约定父方向取 `orthogonal(grid.orientation)`，这样根分支的
 * 子节点方向刚好等于 `grid.orientation`。
 */
function parseNode(value: unknown, parentSplit: Orientation): GridNode | null {
  if (!isRecord(value)) {
    return null;
  }
  if (value.type === 'leaf') {
    if (!isRecord(value.data)) {
      return null;
    }
    const { id, views, activeView } = value.data;
    if (typeof id !== 'string' || !Array.isArray(views)) {
      return null;
    }
    const names = views.filter((view): view is string => typeof view === 'string');
    if (names.length === 0) {
      return null;
    }
    return {
      leaf: {
        groupId: id,
        views: names,
        ...(typeof activeView === 'string' ? { activeView } : {}),
      },
    };
  }
  if (value.type !== 'branch' || !Array.isArray(value.data)) {
    return null;
  }
  const orientation = orthogonal(parentSplit);
  const children = value.data
    .map((child) => parseNode(child, orientation))
    .filter((child): child is GridNode => child !== null);
  if (children.length === 0) {
    return null;
  }
  return { branch: { orientation, children } };
}

function parseLayout(layout: SerializedDockview): GridNode | null {
  const grid: unknown = layout.grid;
  if (!isRecord(grid)) {
    return null;
  }
  const orientation = grid.orientation;
  if (orientation !== 'HORIZONTAL' && orientation !== 'VERTICAL') {
    return null;
  }
  return parseNode(grid.root, orthogonal(orientation));
}

function locate(node: GridNode, panelId: string, steps: readonly SiblingStep[]): LocatedLeaf | null {
  if ('leaf' in node) {
    return node.leaf.views.includes(panelId) ? { leaf: node.leaf, steps } : null;
  }
  const { orientation, children } = node.branch;
  for (let index = 0; index < children.length; index++) {
    const child = children[index];
    if (!child) {
      continue;
    }
    const found = locate(child, panelId, [
      ...steps,
      { orientation, index, siblings: children },
    ]);
    if (found) {
      return found;
    }
  }
  return null;
}

/** 这个标签组里当前仍可见的一个面板（优先活动标签）。 */
function visiblePanel(leaf: GridLeaf, visibleIds: ReadonlySet<string>): string | undefined {
  if (leaf.activeView && visibleIds.has(leaf.activeView)) {
    return leaf.activeView;
  }
  return leaf.views.find((view) => visibleIds.has(view));
}

/** 子树里离隐藏面板最近的那个仍可见的面板（前驱取末尾，后继取开头）。 */
function edgeVisiblePanel(
  node: GridNode,
  visibleIds: ReadonlySet<string>,
  fromEnd: boolean,
): string | undefined {
  if ('leaf' in node) {
    return visiblePanel(node.leaf, visibleIds);
  }
  const children = fromEnd ? [...node.branch.children].reverse() : node.branch.children;
  for (const child of children) {
    const found = edgeVisiblePanel(child, visibleIds, fromEnd);
    if (found) {
      return found;
    }
  }
  return undefined;
}

function withSize(
  referencePanel: string,
  direction: PlacementDirection,
  orientation: Orientation,
  measured: { readonly width?: number; readonly height?: number } | undefined,
): PanelPlacement {
  if (!measured) {
    return { referencePanel, direction };
  }
  const size =
    orientation === 'HORIZONTAL'
      ? measured.width
        ? { width: measured.width }
        : undefined
      : measured.height
        ? { height: measured.height }
        : undefined;
  return size ? { referencePanel, direction, size } : { referencePanel, direction };
}

/**
 * 算出隐藏面板重新出现时应挂到哪个面板旁边。
 *
 * - 原来和其它面板同组（标签页）→ 挂回同组；
 * - 否则按网格树从内到外找最近的前/后兄弟子树，挂到它最靠近的可见面板旁边。
 *   找不到任何可见锚点时返回 undefined，调用方自行回退到声明的 attachTo。
 */
export function findPanelPlacement(
  layout: SerializedDockview,
  panelId: string,
  visibleIds: ReadonlySet<string>,
  measured?: { readonly width?: number; readonly height?: number },
): PanelPlacement | undefined {
  const root = parseLayout(layout);
  const located = root ? locate(root, panelId, []) : null;
  if (!located) {
    return undefined;
  }
  const sameGroup = located.leaf.views.find(
    (view) => view !== panelId && visibleIds.has(view),
  );
  if (sameGroup) {
    return { referencePanel: sameGroup, direction: 'within' };
  }
  for (let depth = located.steps.length - 1; depth >= 0; depth--) {
    const step = located.steps[depth];
    if (!step) {
      continue;
    }
    for (let index = step.index - 1; index >= 0; index--) {
      const sibling = step.siblings[index];
      const referencePanel = sibling ? edgeVisiblePanel(sibling, visibleIds, true) : undefined;
      if (referencePanel) {
        return withSize(
          referencePanel,
          step.orientation === 'HORIZONTAL' ? 'right' : 'below',
          step.orientation,
          measured,
        );
      }
    }
    for (let index = step.index + 1; index < step.siblings.length; index++) {
      const sibling = step.siblings[index];
      const referencePanel = sibling ? edgeVisiblePanel(sibling, visibleIds, false) : undefined;
      if (referencePanel) {
        return withSize(
          referencePanel,
          step.orientation === 'HORIZONTAL' ? 'left' : 'above',
          step.orientation,
          measured,
        );
      }
    }
  }
  return undefined;
}
