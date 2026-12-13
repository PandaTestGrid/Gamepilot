/**
 * 画布右侧的模块详情栏：选中模块才展开，取消选中/没有选择时收起，画布占满。
 */
import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ModuleDetailsRail } from '@/features/graph/flow/ModuleDetailsRail';
import { useDeviceStore } from '@/stores/device.store';
import { useGraphStore } from '@/stores/graph.store';
import type { GraphData } from '@/types';

vi.mock('@/features/graph/flow/FlowStepEditor', () => ({
  FlowStepEditor: ({ step }: { step: { id: string } }) => <div data-testid="flow-step-editor">{step.id}</div>,
}));

const DEVICE = 'dev-1';
const graph: GraphData = {
  deviceId: DEVICE,
  nodes: [],
  edges: [],
  recognizers: [],
  variables: [],
  activeNodeId: null,
  pendingNodeId: null,
  flow: { steps: [{ id: 's_1', type: 'click', params: {} }] },
};

beforeEach(() => {
  useDeviceStore.setState({ activeId: DEVICE });
  useGraphStore.setState({ graphs: { [DEVICE]: graph }, selectedNodeId: null });
});

function renderRail() {
  return render(
    <ModuleDetailsRail>
      <div data-testid="canvas-body" />
    </ModuleDetailsRail>,
  );
}

describe('画布右侧模块详情栏', () => {
  it('没有选中模块时不展开详情，画布仍在', () => {
    renderRail();

    expect(screen.getByTestId('canvas-body')).toBeInTheDocument();
    expect(screen.queryByTestId('module-details')).toBeNull();
    expect(document.querySelector('[data-panel-id="details"]')).toBeNull();
    expect(screen.queryByTitle('拖动改详情宽度')).toBeNull();
  });

  it('旧工作流残留的选中 ID 不占用空白详情宽度', () => {
    useGraphStore.setState({ selectedNodeId: 'missing-step' });
    renderRail();
    expect(screen.queryByTitle('拖动改详情宽度')).toBeNull();
    expect(screen.queryByTestId('module-details')).toBeNull();
    expect(screen.getByTestId('canvas-body')).toBeInTheDocument();
  });

  it('选中模块 → 右侧展开该模块的详情；取消选中后收起', () => {
    renderRail();

    act(() => {
      useGraphStore.getState().selectNode('s_1');
    });
    expect(screen.getByTestId('module-details')).toBeInTheDocument();
    expect(screen.getByTestId('flow-step-editor')).toHaveTextContent('s_1');
    expect(screen.getByTestId('canvas-body')).toBeInTheDocument();

    act(() => {
      useGraphStore.getState().selectNode(null);
    });
    expect(screen.queryByTestId('module-details')).toBeNull();
    expect(document.querySelector('[data-panel-id="details"]')).toBeNull();
    expect(screen.queryByTitle('拖动改详情宽度')).toBeNull();
    expect(screen.getByTestId('canvas-body')).toBeInTheDocument();
  });
});
