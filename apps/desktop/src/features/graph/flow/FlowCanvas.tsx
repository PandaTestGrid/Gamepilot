/**
 * 步骤链 React Flow 画布（模块顺序 = flow.steps 顺序）。
 * 官方 @xyflow/react + 项目 graph.css；手势与旧状态图一致（见 features/graph/README.md）。
 *
 * 实现已拆分：状态/同步在 `canvas/use-flow-canvas-state.ts`，交互在
 * `canvas/use-flow-canvas-interactions.ts`，React Flow 装配与浮层在 `canvas/FlowCanvasView.tsx`。
 * 本文件只保留导出入口与"是否启用模块拖放"的分支。
 */
import '@xyflow/react/dist/style.css';

import '@/features/graph/graph.css';

import { type ReactNode } from 'react';

import { FlowCanvasView } from '@/features/graph/flow/canvas/FlowCanvasView';
import { useOptionalFlowModulePointerDrag } from '@/features/graph/flow/flow-module-pointer-drag';
import type { GraphData } from '@/types';

function FlowCanvasWithModuleDrag(props: {
  graph: GraphData | undefined;
  readOnly?: boolean;
  allowManualConnect?: boolean;
}): ReactNode {
  const moduleDrag = useOptionalFlowModulePointerDrag();
  return <FlowCanvasView {...props} moduleDrag={moduleDrag} />;
}

export function FlowCanvas({
  graph,
  readOnly = false,
  allowManualConnect = true,
}: {
  graph: GraphData | undefined;
  readOnly?: boolean;
  allowManualConnect?: boolean;
}): ReactNode {
  if (readOnly) {
    return <FlowCanvasView graph={graph} readOnly allowManualConnect={false} moduleDrag={null} />;
  }
  return <FlowCanvasWithModuleDrag graph={graph} readOnly={false} allowManualConnect={allowManualConnect} />;
}
