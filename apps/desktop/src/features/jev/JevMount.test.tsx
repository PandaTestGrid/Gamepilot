/**
 * 挂载测试：Jev 类型的工作流打开时，中间栏直接渲染 JevPanel（类型绑在文件上，没有固定页签）。
 *
 * 画布本身在 JevPanel.test.tsx 里用真的 React Flow 测；这里只验证「文件类型 → 面板」这条线。
 */
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(() => Promise.resolve({})) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(() => Promise.resolve(() => undefined)) }));

vi.mock('@xyflow/react', () => ({
  ReactFlow: () => null,
  ReactFlowProvider: ({ children }: { children?: unknown }) => children,
  MiniMap: () => null,
  Controls: () => null,
  Background: () => null,
  Handle: () => null,
  Position: { Left: 'left', Right: 'right', Top: 'top', Bottom: 'bottom' },
  MarkerType: { ArrowClosed: 'arrowclosed' },
  ConnectionMode: { Strict: 'strict', Loose: 'loose' },
  BackgroundVariant: { Dots: 'dots' },
  useNodesState: (initial: unknown[]) => [initial, () => undefined, () => undefined],
  useEdgesState: (initial: unknown[]) => [initial, () => undefined, () => undefined],
  useReactFlow: () => ({ fitView: () => Promise.resolve() }),
  useViewport: () => ({ zoom: 1 }),
}));

vi.mock('@/lib/jev/jev-rpc', () => ({
  jevGet: vi.fn().mockResolvedValue({ exists: false, path: '', automation: null }),
  jevSave: vi.fn(),
  jevTest: vi.fn(),
  jevRunStart: vi.fn(),
  jevRunStop: vi.fn(),
  jevRunStatus: vi.fn().mockResolvedValue({ running: false, workflowRoot: '', runId: null, status: 'idle' }),
}));

import { GraphPane } from '@/layout/graph-pane/GraphPane';
import { useDeviceStore } from '@/stores/device.store';
import { useLibraryStore } from '@/stores/library.store';
import { useSessionStore } from '@/stores/session.store';
import { useUiStore } from '@/stores/ui.store';
import type { ProjectInfo } from '@/lib/rpc';

const ROOT = '/p/甲/斗技';

function workflowInfo(root: string): ProjectInfo {
  return { root, graphPath: `${root}/graph.json`, nodes: 0, edges: 0, recognizers: 0, templates: 0 };
}

beforeEach(() => {
  window.localStorage.clear();
  useUiStore.setState({
    openWorkflowTabs: [ROOT],
    startPageOpen: false,
    settingsOpen: false,
    flowGlobalSettingsOpen: false,
  });
  useSessionStore.setState({
    currentWorkflow: workflowInfo(ROOT),
    switchingWorkflow: false,
    switchingWorkflowRoot: '',
    running: {},
    runningWorkflowRoots: {},
  });
  useLibraryStore.setState({
    workflows: [
      {
        name: '斗技',
        root: ROOT,
        nodes: 0,
        edges: 0,
        recognizers: 0,
        templates: 0,
        modified: 0,
        type: 'jev',
      },
    ],
  });
  useDeviceStore.setState({ activeId: 'dev', devices: [] });
});

describe('Jev 类型工作流的挂载', () => {
  it('打开 Jev 类型工作流：中间栏直接渲染 JevPanel（头部 + 画布 + 决策日志）', async () => {
    render(<GraphPane />);

    expect(await screen.findByTestId('jev-header')).toBeInTheDocument();
    expect(screen.getByTestId('jev-canvas')).toBeInTheDocument();
    expect(screen.getByTestId('jev-decision-log')).toBeInTheDocument();
  });
});
