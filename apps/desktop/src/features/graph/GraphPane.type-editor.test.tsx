/**
 * 工作流类型 → 主编辑区直接打开哪个编辑器（`GraphPane` 的接线）。
 *
 * 类型**绑在文件上**（清单 `workflow.json` 的 `type`），标签条里只有打开的文件：
 *   - 行为树 → 主编辑区直接是策略编辑器；
 *   - Jev → 直接是 Jev 编辑器；
 *   - 流程 → 直接是流程画布。
 * 没有「策略 / Jev」这种固定按钮，换工作流 = 按新文件的类型换编辑器。
 */
import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { GraphPane } from '@/layout/graph-pane/GraphPane';
import { useLibraryStore } from '@/stores/library.store';
import { useSessionStore } from '@/stores/session.store';
import { useUiStore } from '@/stores/ui.store';
import type { ProjectInfo, WorkflowSummary } from '@/lib/rpc';
import type { WorkflowType } from '@/lib/workflow/workflow-type';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(() => Promise.resolve({})) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(() => Promise.resolve(() => undefined)) }));

// 画布细节在 flow / jev / policy 各自的测试里；这里只关心主编辑区渲染了哪个编辑器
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
// 策略 / Jev 编辑器本体各自有 mount 测试；这里只验「该不该挂它」
vi.mock('@/features/policy/PolicyPanel', () => ({ PolicyPanel: () => <div data-testid="policy-panel" /> }));
vi.mock('@/features/jev/JevPanel', () => ({ JevPanel: () => <div data-testid="jev-panel" /> }));

const A = '/p/甲/斗技';
const B = '/p/乙/百鬼';

function workflowInfo(root: string, type?: WorkflowType | ''): ProjectInfo {
  return {
    root,
    graphPath: `${root}/graph.json`,
    nodes: 0,
    edges: 0,
    recognizers: 0,
    templates: 0,
    ...(type === undefined ? {} : { type }),
  };
}

function summary(root: string, type: WorkflowType): WorkflowSummary {
  const name = root.split('/').pop() ?? root;
  return { name, root, nodes: 0, edges: 0, recognizers: 0, templates: 0, modified: 0, type };
}

/** 标签条里的标签文字（类型图标是 svg，不占文字）——只应该有打开的文件。 */
function tabLabels(): (string | null)[] {
  return screen.getAllByRole('tab').map((tab) => tab.textContent);
}

/** 某个标签上的类型图标（像代码编辑器每个标签前面的文件类型图标）。 */
function tabIconType(label: string): string | null {
  return (
    screen
      .getByText(label)
      .closest('[role="tab"]')
      ?.querySelector('[data-testid="workflow-type-icon"]')
      ?.getAttribute('data-type') ?? null
  );
}

describe('工作流类型决定主编辑区打开哪个编辑器', () => {
  beforeEach(() => {
    useUiStore.setState({
      openWorkflowTabs: [],
      startPageOpen: false,
      flowGlobalSettingsOpen: false,
      flowDockOpen: false,
      aiEditor: null,
      aiEditorTabs: [],
      aiEditorActive: false,
      leftPaneOpen: true,
      rightPaneOpen: true,
    });
    useLibraryStore.setState({ workflows: [] });
    useSessionStore.setState({
      currentWorkflow: null,
      switchingWorkflow: false,
      switchingWorkflowRoot: '',
      holdRunningDuringSwitch: false,
      running: {},
      runningWorkflowRoots: {},
      switchWorkflow: vi.fn(() => Promise.resolve()),
    });
  });

  it('分离运行日志时保留画布且不挂载内嵌日志', () => {
    const { rerender } = render(<GraphPane />);
    expect(screen.getByTestId('flow-run-log-toggle')).toBeInTheDocument();
    rerender(<GraphPane detachedRunLog />);
    expect(screen.getByTestId('flow-canvas-wrap')).toBeInTheDocument();
    expect(screen.queryByTestId('flow-run-log-toggle')).toBeNull();
  });

  it('行为树：主编辑区直接是策略编辑器（标签条里只有文件，没有固定的「策略」按钮）', () => {
    useUiStore.setState({ openWorkflowTabs: [A] });
    useLibraryStore.setState({ workflows: [summary(A, 'policy')] });
    useSessionStore.setState({ currentWorkflow: workflowInfo(A) });

    render(<GraphPane />);

    expect(screen.getByTestId('policy-panel')).toBeInTheDocument();
    expect(screen.queryByTestId('jev-panel')).toBeNull();
    expect(tabLabels()).toEqual(['斗技']);
    // 类型图标跟着文件走
    expect(tabIconType('斗技')).toBe('policy');
    // 固定按钮已删除：标签条里不会有「策略 / Jev」这种不带文件的标签
    expect(screen.queryByRole('tab', { name: '策略' })).toBeNull();
    expect(screen.queryByRole('tab', { name: 'Jev' })).toBeNull();
    // 顶部工具条只有一份：策略的「运行 + 自动排列」都注册在上面，不再叠一条流程工具条
    expect(screen.queryByTitle('更多工作流操作')).toBeNull();
  });

  it('Jev：主编辑区直接是 Jev 编辑器', () => {
    useUiStore.setState({ openWorkflowTabs: [B] });
    useLibraryStore.setState({ workflows: [summary(B, 'jev')] });
    useSessionStore.setState({ currentWorkflow: workflowInfo(B) });

    render(<GraphPane />);

    expect(screen.getByTestId('jev-panel')).toBeInTheDocument();
    expect(tabLabels()).toEqual(['百鬼']);
    expect(tabIconType('百鬼')).toBe('jev');
    // Jev 的运行/停止也注册在顶部工具条，不再显示流程工具条
    expect(screen.queryByTitle('更多工作流操作')).toBeNull();
  });

  it('切工作区后列表还没刷新：按引擎回的当前工作流类型打开 Jev（不会按成流程）', () => {
    useUiStore.setState({ openWorkflowTabs: [B] });
    // 切到别的工作区后，当前工作流的列表（L）还没刷新/不在当前工作区列表里
    useLibraryStore.setState({ workflows: [] });
    useSessionStore.setState({ currentWorkflow: workflowInfo(B, 'jev') });

    render(<GraphPane />);

    expect(screen.getByTestId('jev-panel')).toBeInTheDocument();
    expect(screen.queryByTestId('flow-canvas-wrap')).toBeNull();
    // 流程工具条不能出现（那说明被当成流程打开了）
    expect(screen.queryByTitle('更多工作流操作')).toBeNull();
  });

  it('流程：主编辑区直接是流程画布（顶部工具条也是流程的）', () => {
    useUiStore.setState({ openWorkflowTabs: [A] });
    useLibraryStore.setState({ workflows: [summary(A, 'flow')] });
    useSessionStore.setState({ currentWorkflow: workflowInfo(A) });

    render(<GraphPane />);

    expect(screen.getByTestId('flow-canvas-wrap')).toBeInTheDocument();
    expect(screen.queryByTestId('policy-panel')).toBeNull();
    expect(tabLabels()).toEqual(['斗技']);
    expect(tabIconType('斗技')).toBe('flow');
    expect(screen.getByTitle('更多工作流操作')).toBeInTheDocument();
  });

  it('换工作流 = 按新文件的类型换编辑器（流程 → Jev）', async () => {
    useUiStore.setState({ openWorkflowTabs: [A, B] });
    useLibraryStore.setState({ workflows: [summary(A, 'flow'), summary(B, 'jev')] });
    useSessionStore.setState({ currentWorkflow: workflowInfo(A) });

    render(<GraphPane />);
    expect(screen.getByTestId('flow-canvas-wrap')).toBeInTheDocument();
    expect(screen.queryByTestId('jev-panel')).toBeNull();

    // 换工作流会触发画布/工具栏的异步刷新，包在 act 里等它们落地
    await act(async () => {
      useSessionStore.setState({ currentWorkflow: workflowInfo(B) });
      await Promise.resolve();
    });

    expect(screen.getByTestId('jev-panel')).toBeInTheDocument();
    expect(screen.queryByTestId('flow-canvas-wrap')).toBeNull();
  });

  it('开始页开着（还没选任何文件）：行为树工作流也不显示策略画布，显示开始页', () => {
    useUiStore.setState({ openWorkflowTabs: [A], startPageOpen: true });
    useLibraryStore.setState({ workflows: [summary(A, 'policy')] });
    useSessionStore.setState({ currentWorkflow: workflowInfo(A) });

    render(<GraphPane />);

    // 没有打开的文件就没有文档可看：即使当前工作流是行为树，也先给开始页
    expect(screen.queryByTestId('policy-panel')).toBeNull();
    expect(screen.getByText('打开工作区')).toBeInTheDocument();
    // 开始页上不显示流程画布工具条（还没有文档）
    expect(screen.queryByTitle('更多工作流操作')).toBeNull();
  });

  it('关掉当前文件的标签：回到开始页，不留在策略画布', () => {
    useUiStore.setState({ openWorkflowTabs: [A], startPageOpen: false });
    useLibraryStore.setState({ workflows: [summary(A, 'policy')] });
    useSessionStore.setState({ currentWorkflow: workflowInfo(A) });

    render(<GraphPane />);
    expect(screen.getByTestId('policy-panel')).toBeInTheDocument();

    act(() => {
      useUiStore.getState().closeWorkflowTab(A);
    });

    expect(screen.queryByTestId('policy-panel')).toBeNull();
    expect(screen.getByText('打开工作区')).toBeInTheDocument();
  });

  it('关掉最后一个标签：标签条整条不渲染（没有固定按钮撑着）', () => {
    useUiStore.setState({ openWorkflowTabs: [A] });
    useLibraryStore.setState({ workflows: [summary(A, 'flow')] });
    useSessionStore.setState({ currentWorkflow: workflowInfo(A) });

    const { rerender } = render(<GraphPane />);
    expect(screen.getAllByRole('tab')).toHaveLength(1);

    act(() => {
      useUiStore.setState({ openWorkflowTabs: [] });
    });
    rerender(<GraphPane />);

    expect(screen.queryAllByRole('tab')).toHaveLength(0);
  });
});
