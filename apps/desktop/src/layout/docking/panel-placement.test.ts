import { expect, it } from 'vitest';
import type { SerializedDockview } from 'dockview-react';

import { findPanelPlacement } from './panel-placement';

type Leaf = { type: 'leaf'; size: number; data: { id: string; views: string[]; activeView?: string } };
type Branch = { type: 'branch'; size: number; data: Node[] };
type Node = Leaf | Branch;

const leaf = (id: string, views: string[] = [id], activeView?: string): Leaf => ({
  type: 'leaf',
  size: 100,
  data: { id, views, ...(activeView ? { activeView } : {}) },
});
const branch = (children: Node[]): Branch => ({ type: 'branch', size: 100, data: children });

function layout(root: Node, orientation: 'HORIZONTAL' | 'VERTICAL' = 'HORIZONTAL'): SerializedDockview {
  return { grid: { root, width: 1200, height: 800, orientation }, panels: {} } as unknown as SerializedDockview;
}

it('隐藏后按原来的左右邻居恢复位置，并带上宽度', () => {
  const grid = layout(branch([leaf('a'), leaf('b'), leaf('c')]));
  expect(findPanelPlacement(grid, 'b', new Set(['a', 'c']), { width: 360, height: 800 })).toEqual({
    referencePanel: 'a',
    direction: 'right',
    size: { width: 360 },
  });
  expect(findPanelPlacement(grid, 'a', new Set(['b', 'c']), { width: 300 })).toEqual({
    referencePanel: 'b',
    direction: 'left',
    size: { width: 300 },
  });
  expect(findPanelPlacement(grid, 'c', new Set(['a', 'b']), { width: 300 })).toEqual({
    referencePanel: 'b',
    direction: 'right',
    size: { width: 300 },
  });
});

it('原来和其它面板同组时恢复成同一个标签组，而不是另开一列', () => {
  const grid = layout(branch([leaf('a'), leaf('group', ['group', 'b'], 'b')]));
  expect(findPanelPlacement(grid, 'group', new Set(['a', 'b']), { width: 400 })).toEqual({
    referencePanel: 'b',
    direction: 'within',
  });
});

it('嵌套分支里按分支方向恢复上下位置并带上高度', () => {
  const grid = layout(
    branch([leaf('a'), branch([leaf('b'), leaf('c')]), leaf('d')]),
  );
  expect(findPanelPlacement(grid, 'c', new Set(['a', 'b', 'd']), { width: 400, height: 300 })).toEqual({
    referencePanel: 'b',
    direction: 'below',
    size: { height: 300 },
  });
  expect(findPanelPlacement(grid, 'b', new Set(['a', 'c', 'd']), { width: 400, height: 300 })).toEqual({
    referencePanel: 'c',
    direction: 'above',
    size: { height: 300 },
  });
  // 同分支里没有可见邻居时，退到父级找锚点。
  expect(findPanelPlacement(grid, 'b', new Set(['a', 'd']), { width: 400, height: 300 })).toEqual({
    referencePanel: 'a',
    direction: 'right',
    size: { width: 400 },
  });
});

it('竖向根按上下方向恢复', () => {
  const grid = layout(branch([leaf('a'), leaf('b')]), 'VERTICAL');
  expect(findPanelPlacement(grid, 'b', new Set(['a']), { width: 400, height: 300 })).toEqual({
    referencePanel: 'a',
    direction: 'below',
    size: { height: 300 },
  });
});

it('没有可见锚点时不猜位置', () => {
  const grid = layout(branch([leaf('a'), leaf('b')]));
  expect(findPanelPlacement(grid, 'a', new Set())).toBeUndefined();
  expect(findPanelPlacement(grid, 'missing', new Set(['a']))).toBeUndefined();
});
