/**
 * 中间的 IDE 式标签条：点一个开一个、✕ 关掉、关掉当前那个接相邻那个。
 *
 * 这里只管"标签条 → 会话层"这条链路（切目录由 `switchWorkflow` 负责，它自己那套有测试）。
 * 关标签**不删文件**，所以任何一个用例都不该出现删除类调用。
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { invoke } from '@tauri-apps/api/core';
import { useWorkspaceModeStore } from '@/stores/workspace-mode.store';
import { useMapDocumentsStore as navigationStore } from '@/stores/map-documents.store';
import { useTrainingProjectSelectionStore as trainingStore } from '@/layout/training/training-project-selection.store';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { GraphTabs } from '@/features/graph/GraphTabs';
import { GraphPane } from '@/layout/graph-pane/GraphPane';
import { useDeviceStore } from '@/stores/device.store';
import { useLibraryStore } from '@/stores/library.store';
import { useSessionStore } from '@/stores/session.store';
import { useUiStore } from '@/stores/ui.store';
import type { ProjectInfo } from '@/lib/rpc';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(() => Promise.resolve({})) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(() => Promise.resolve(() => undefined)) }));

// 画布本身在 graph-selection.test.tsx 里测；这里只要 GraphPane 能渲染出"头 + 空态"
vi.mock('@xyflow/react', () => ({
  ReactFlow: () => null,
  MiniMap: () => null,
  Controls: () => null,
  Background: () => null,
  Handle: () => null,
  Position: { Left: 'left', Right: 'right' },
  MarkerType: { ArrowClosed: 'arrowclosed' },
  ConnectionMode: { Strict: 'strict', Loose: 'loose' },
  BackgroundVariant: { Dots: 'dots' },
  useNodesState: (initial: unknown[]) => [initial, () => undefined, () => undefined],
}));

const A = '/p/甲/斗技';
const B = '/p/甲/百鬼';
const C = '/p/乙/排位';

function workflowInfo(root: string): ProjectInfo {
  return { root, graphPath: `${root}/graph.json`, nodes: 0, edges: 0, recognizers: 0, templates: 0 };
}

/** 摆好"开着哪几张 + 当前是哪张"，返回被替换掉的 switchWorkflow 探针。 */
function setup(open: string[], current: string): ReturnType<typeof vi.fn> {
  const switchWorkflow = vi.fn(() => Promise.resolve());
  useUiStore.setState({ openWorkflowTabs: open });
  useSessionStore.setState({
    currentWorkflow: current ? workflowInfo(current) : null,
    switchWorkflow,
  });
  render(<GraphTabs />);
  return switchWorkflow;
}

describe('状态图标签条', () => {
  beforeEach(() => {
    useUiStore.setState({ openWorkflowTabs: [] });
    useSessionStore.setState({
      currentWorkflow: null,
      switchingWorkflow: false,
      switchingWorkflowRoot: '',
      holdRunningDuringSwitch: false,
      running: {},
      runningWorkflowRoots: {},
    });
  });

  it('一张标签一个目录名（任务名 = 目录名，和右栏树一致）', () => {
    setup([A, B], A);

    expect(screen.getByText('斗技')).toBeInTheDocument();
    expect(screen.getByText('百鬼')).toBeInTheDocument();
  });

  it('没有打开的东西时整条不渲染（面板头回到「状态图」标题）', () => {
    const { container } = render(<GraphTabs />);
    expect(container).toBeEmptyDOMElement();
  });

  it('点非当前标签 = 切过去；点当前那个不重复切（避免白热重载一次）', async () => {
    const user = userEvent.setup();
    const switchWorkflow = setup([A, B], A);

    await user.click(screen.getByText('百鬼'));
    expect(switchWorkflow).toHaveBeenCalledWith(B);

    await user.click(screen.getByText('斗技'));
    expect(switchWorkflow).toHaveBeenCalledTimes(1);
  });

  it('✕ 关掉当前那张 → 从列表移除并切到相邻的（右边优先）', async () => {
    const user = userEvent.setup();
    const switchWorkflow = setup([A, B, C], B);

    await user.click(screen.getAllByTitle('关闭这个标签（只是关掉界面，文件还在）')[1] as HTMLElement);

    expect(useUiStore.getState().openWorkflowTabs).toEqual([A, C]);
    expect(switchWorkflow).toHaveBeenCalledWith(C);
  });

  it('✕ 关掉不是当前那张 → 只是移除，不切目录', async () => {
    const user = userEvent.setup();
    const switchWorkflow = setup([A, B], B);

    await user.click(screen.getAllByTitle('关闭这个标签（只是关掉界面，文件还在）')[0] as HTMLElement);

    expect(useUiStore.getState().openWorkflowTabs).toEqual([B]);
    expect(switchWorkflow).not.toHaveBeenCalled();
  });

  it('关掉最后一个：标签条清空、**不切目录**（引擎那边还指着这个目录，中间显示空态）', async () => {
    const user = userEvent.setup();
    const switchWorkflow = setup([A], A);

    await user.click(screen.getByTitle('关闭这个标签（只是关掉界面，文件还在）'));

    expect(useUiStore.getState().openWorkflowTabs).toEqual([]);
    expect(switchWorkflow).not.toHaveBeenCalled();
  });

  it('把工作流标签拖出标签条下方：切到相邻标签并拆成独立窗口', async () => {
    const globals = globalThis as { __TAURI_INTERNALS__?: unknown };
    globals.__TAURI_INTERNALS__ = {};
    vi.mocked(invoke).mockClear();
    try {
      const switchWorkflow = setup([A, B], A);
      const label = screen.getByText('斗技');
      const titleButton = label.closest('button[role="presentation"]');
      expect(titleButton).not.toBeNull();
      fireEvent.pointerDown(titleButton!, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
      fireEvent.pointerMove(window, { clientX: 10, clientY: 220, pointerId: 1 });
      fireEvent.pointerUp(window, { clientX: 10, clientY: 220, pointerId: 1 });
      await waitFor(() => {
        expect(invoke).toHaveBeenCalledWith(
          'open_workflow_window',
          expect.objectContaining({ workflowRoot: A }),
        );
      });
      expect(switchWorkflow).toHaveBeenCalledWith(B);
      await waitFor(() => expect(useUiStore.getState().openWorkflowTabs).toEqual([B]));
    } finally {
      delete globals.__TAURI_INTERNALS__;
    }
  });

  it('左右拖动工作流标签：在标签条内交换顺序，不拆出窗口', async () => {
    const globals = globalThis as { __TAURI_INTERNALS__?: unknown };
    globals.__TAURI_INTERNALS__ = {};
    vi.mocked(invoke).mockClear();
    const originalElementFromPoint = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');
    try {
      setup([A, B, C], A);
      const list = screen.getByRole('tablist');
      vi.spyOn(list, 'getBoundingClientRect').mockReturnValue({
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        right: 600,
        bottom: 28,
        width: 600,
        height: 28,
        toJSON: () => ({}),
      });
      const targetTab = screen.getByText('排位').closest<HTMLElement>('[data-workflow-root]');
      Object.defineProperty(document, 'elementFromPoint', {
        value: vi.fn(() => targetTab),
        configurable: true,
      });
      const titleButton = screen.getByText('斗技').closest('button[role="presentation"]');
      expect(titleButton).not.toBeNull();
      fireEvent.pointerDown(titleButton!, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
      fireEvent.pointerMove(window, { clientX: 200, clientY: 10, pointerId: 1 });
      expect(document.querySelector('.workflow-tab-ghost')?.textContent).toContain('斗技');
      fireEvent.pointerUp(window, { clientX: 200, clientY: 10, pointerId: 1 });
      await waitFor(() => expect(useUiStore.getState().openWorkflowTabs).toEqual([B, C, A]));
      expect(invoke).not.toHaveBeenCalledWith('open_workflow_window', expect.anything());
    } finally {
      if (originalElementFromPoint) {
        Object.defineProperty(document, 'elementFromPoint', originalElementFromPoint);
      } else {
        delete (document as { elementFromPoint?: unknown }).elementFromPoint;
      }
      delete globals.__TAURI_INTERNALS__;
    }
  });

  it('切走之后：还在跑的那份工作流标签前面有运行点（不要转圈）', () => {
    useDeviceStore.setState({
      devices: [
        {
          id: 'dev-1',
          name: 'MuMu',
          kind: 'emulator',
          uri: 'Android://127.0.0.1:7555/dev-1',
          resolution: [1080, 1920],
          fps: 20,
          status: 'connected',
        },
      ],
      activeId: 'dev-1',
    });
    useUiStore.setState({ openWorkflowTabs: [A, B] });
    useSessionStore.setState({
      currentWorkflow: workflowInfo(B),
      running: { 'dev-1': true },
      runningWorkflowRoots: { 'dev-1': [A] },
      switchWorkflow: vi.fn(() => Promise.resolve()),
    });
    render(<GraphTabs />);

    const live = screen.getByText('斗技').closest('[role="tab"]');
    expect(live).toHaveAttribute('aria-busy', 'true');
    expect(live?.querySelector('[data-testid="run-live-dot"]')).not.toBeNull();
    expect(live?.querySelector('[data-testid="run-busy-spinner"]')).toBeNull();
    expect(live?.getAttribute('title')).toContain('运行中 · MuMu');
    expect(
      screen.getByText('百鬼').closest('[role="tab"]')?.querySelector('[data-testid="run-live-dot"]'),
    ).toBeNull();
  });

  it('点还在跑的工作流标签：切到那份脚本，并跳到正在跑它的设备', async () => {
    const user = userEvent.setup();
    const switchWorkflow = vi.fn(() => Promise.resolve());
    useDeviceStore.setState({
      devices: [
        {
          id: 'dev-1',
          name: 'MuMu',
          kind: 'emulator',
          uri: 'Android://127.0.0.1:7555/dev-1',
          resolution: [1080, 1920],
          fps: 20,
          status: 'connected',
        },
        {
          id: 'dev-2',
          name: 'SM-G9980',
          kind: 'android',
          uri: 'Android://127.0.0.1:5037/dev-2',
          resolution: [1080, 1920],
          fps: 18,
          status: 'connected',
        },
      ],
      activeId: 'dev-2',
    });
    useUiStore.setState({ openWorkflowTabs: [A, B] });
    useSessionStore.setState({
      currentWorkflow: workflowInfo(B),
      running: { 'dev-1': true },
      runningWorkflowRoots: { 'dev-1': [A] },
      switchWorkflow,
    });
    render(<GraphTabs />);

    await user.click(screen.getByText('斗技'));
    expect(switchWorkflow).toHaveBeenCalledWith(A);
    expect(useDeviceStore.getState().activeId).toBe('dev-1');
  });

  it('运行中关标签：先二次确认，取消不关、确认才关', async () => {
    const user = userEvent.setup();
    useDeviceStore.setState({
      devices: [
        {
          id: 'dev-1',
          name: 'MuMu',
          kind: 'emulator',
          uri: 'Android://127.0.0.1:7555/dev-1',
          resolution: [1080, 1920],
          fps: 20,
          status: 'connected',
        },
      ],
      activeId: 'dev-1',
    });
    useUiStore.setState({ openWorkflowTabs: [A, B] });
    useSessionStore.setState({
      currentWorkflow: workflowInfo(B),
      running: { 'dev-1': true },
      runningWorkflowRoots: { 'dev-1': [A] },
      switchWorkflow: vi.fn(() => Promise.resolve()),
    });
    render(<GraphTabs />);

    await user.click(screen.getByTitle('关闭这个标签（正在运行，会先确认）'));
    expect(useUiStore.getState().openWorkflowTabs).toEqual([A, B]);
    expect(screen.getByTestId('workflow-tab-confirm-close')).toBeInTheDocument();

    await user.click(screen.getByTestId('workflow-tab-cancel-close'));
    expect(useUiStore.getState().openWorkflowTabs).toEqual([A, B]);
    expect(screen.queryByTestId('workflow-tab-confirm-close')).not.toBeInTheDocument();

    await user.click(screen.getByTitle('关闭这个标签（正在运行，会先确认）'));
    await user.click(screen.getByTestId('workflow-tab-confirm-close'));
    expect(useUiStore.getState().openWorkflowTabs).toEqual([B]);
  });

  it('正在切工作流：目标标签前面转圈（哪怕引擎还没把 currentRoot 改过来）', () => {
    useUiStore.setState({ openWorkflowTabs: [A, B] });
    useSessionStore.setState({
      currentWorkflow: workflowInfo(A),
      switchingWorkflow: true,
      switchingWorkflowRoot: B,
      switchWorkflow: vi.fn(() => Promise.resolve()),
    });
    render(<GraphTabs />);

    const target = screen.getByText('百鬼').closest('[role="tab"]');
    expect(target).toHaveAttribute('aria-busy', 'true');
    expect(target?.querySelector('[data-testid="run-busy-spinner"]')).not.toBeNull();
    expect(
      screen.getByText('斗技').closest('[role="tab"]')?.querySelector('[data-testid="run-busy-spinner"]'),
    ).toBeNull();
  });
});

describe('AI 识别器 = 中间栏的文档标签', () => {
  beforeEach(() => {
    useUiStore.setState({
      openWorkflowTabs: [A],
      startPageOpen: false,
      aiEditor: null,
      aiEditorTabs: [],
      aiEditorActive: false,
      leftPaneOpen: true,
      rightPaneOpen: true,
    });
    useSessionStore.setState({
      currentWorkflow: workflowInfo(A),
      switchWorkflow: vi.fn(() => Promise.resolve()),
      switchingWorkflow: false,
      switchingWorkflowRoot: '',
      running: {},
      runningWorkflowRoots: {},
    });
    useDeviceStore.setState({ activeId: 'dev-1' });
  });

  it('打开 AI 识别器：标签条里多一个文档标签，且是选中的', () => {
    useUiStore.getState().openAiEditor('dev-1', 'ai_3', A);
    render(<GraphTabs />);

    const aiTab = screen.getByText('AI 识别 · ai_3').closest('[role="tab"]');
    expect(aiTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('斗技').closest('[role="tab"]')).toHaveAttribute('aria-selected', 'false');
    // 工作流标签仍在同一排（文档可以并存）
    expect(screen.getByText('斗技')).toBeInTheDocument();
  });

  it('关掉 AI 标签 = 关闭 AI 编辑器（回到工作流）', async () => {
    const user = userEvent.setup();
    useUiStore.getState().openAiEditor('dev-1', 'ai_3', A);
    render(<GraphTabs />);

    await user.click(screen.getByTitle('关闭 AI 识别编辑器（回到工作流）'));

    expect(useUiStore.getState().aiEditor).toBeNull();
    expect(useUiStore.getState().aiEditorActive).toBe(false);
  });

  it('新建和编辑各自一个标签：同时开着，互不覆盖', async () => {
    const user = userEvent.setup();
    useUiStore.getState().openAiEditor('dev-1', 'ai_3', A);
    useUiStore.getState().openAiEditor('dev-1', null, A);
    render(<GraphTabs />);

    expect(screen.getByText('AI 识别 · ai_3')).toBeInTheDocument();
    expect(screen.getByText('AI 识别 · 新建')).toBeInTheDocument();
    expect(screen.getByText('AI 识别 · 新建').closest('[role="tab"]')).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(screen.getByText('AI 识别 · ai_3').closest('[role="tab"]')).toHaveAttribute(
      'aria-selected',
      'false',
    );

    // 点编辑那份：切过去，新建那份还在
    await user.click(screen.getByText('AI 识别 · ai_3'));
    expect(useUiStore.getState().aiEditor).toEqual({ deviceId: 'dev-1', label: 'ai_3', root: A });
    expect(screen.getByText('AI 识别 · 新建')).toBeInTheDocument();

    // 关掉编辑那份：新建那份接着显示
    await user.click(screen.getAllByTitle('关闭 AI 识别编辑器（回到工作流）')[0]!);
    expect(useUiStore.getState().aiEditor).toEqual({ deviceId: 'dev-1', label: null, root: A });
    expect(screen.queryByText('AI 识别 · ai_3')).not.toBeInTheDocument();
    expect(screen.getByText('AI 识别 · 新建').closest('[role="tab"]')).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  it('点工作流标签 = 切回画布，AI 文档留在标签条里（不关、也不丢编辑现场）', async () => {
    const user = userEvent.setup();
    const switchWorkflow = vi.fn(() => Promise.resolve());
    useSessionStore.setState({ switchWorkflow });
    useUiStore.getState().openAiEditor('dev-1', 'ai_3', A);
    render(<GraphTabs />);

    await user.click(screen.getByText('斗技'));

    // 文档还开着：只是退到后台，等用户点回来
    expect(useUiStore.getState().aiEditor).toEqual({ deviceId: 'dev-1', label: 'ai_3', root: A });
    expect(useUiStore.getState().aiEditorActive).toBe(false);
    expect(screen.getByText('斗技').closest('[role="tab"]')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('AI 识别 · ai_3').closest('[role="tab"]')).toHaveAttribute(
      'aria-selected',
      'false',
    );
    // 点的是当前那张：不重复切目录
    expect(switchWorkflow).not.toHaveBeenCalled();
  });

  it('点另一张工作流标签：切目录的同时 AI 文档仍然开着', async () => {
    const user = userEvent.setup();
    const switchWorkflow = vi.fn(() => Promise.resolve());
    useUiStore.setState({ openWorkflowTabs: [A, B] });
    useSessionStore.setState({ switchWorkflow });
    useUiStore.getState().openAiEditor('dev-1', 'ai_3', A);
    render(<GraphTabs />);

    await user.click(screen.getByText('百鬼'));

    expect(useUiStore.getState().aiEditor).toEqual({ deviceId: 'dev-1', label: 'ai_3', root: A });
    expect(useUiStore.getState().aiEditorActive).toBe(false);
    expect(switchWorkflow).toHaveBeenCalledWith(B);
  });

  it('点 AI 标签 = 把开着的文档切回前面（不重新打开）', async () => {
    const user = userEvent.setup();
    useUiStore.getState().openAiEditor('dev-1', 'ai_3', A);
    useUiStore.getState().activateWorkflowDocument();
    render(<GraphTabs />);

    await user.click(screen.getByText('AI 识别 · ai_3'));

    expect(useUiStore.getState().aiEditor).toEqual({ deviceId: 'dev-1', label: 'ai_3', root: A });
    expect(useUiStore.getState().aiEditorActive).toBe(true);
    expect(screen.getByText('AI 识别 · ai_3').closest('[role="tab"]')).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(screen.getByText('斗技').closest('[role="tab"]')).toHaveAttribute('aria-selected', 'false');
  });

  it('从工作区切到其他工作流后，旧 AI 文档不占用新工作流的选中态', () => {
    useUiStore.setState({ openWorkflowTabs: [A, B] });
    useUiStore.getState().openAiEditor('dev-1', null, A);
    useSessionStore.setState({ currentWorkflow: workflowInfo(B) });
    render(<GraphTabs />);

    expect(screen.getByText('百鬼').closest('[role="tab"]')).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByText('AI 识别 · 新建')).not.toBeInTheDocument();
    expect(useUiStore.getState().aiEditorTabs).toHaveLength(1);
  });

  it('不同工作流的同名 AI 文档只显示当前工作流的一份', () => {
    useUiStore.getState().openAiEditor('dev-1', null, B);
    useUiStore.getState().openAiEditor('dev-1', null, A);
    render(<GraphTabs />);

    expect(screen.getAllByText('AI 识别 · 新建')).toHaveLength(1);
    expect(screen.getByText('AI 识别 · 新建').closest('[role="tab"]')).toHaveAttribute('aria-selected', 'true');
  });

  it('已选 AI 文档不在打开列表时仍选中工作流', () => {
    useUiStore.setState({
      aiEditor: { deviceId: 'dev-1', label: null, root: A },
      aiEditorTabs: [],
      aiEditorActive: true,
    });
    render(<GraphTabs />);

    expect(screen.getByText('斗技').closest('[role="tab"]')).toHaveAttribute('aria-selected', 'true');
  });

  it('没有工作流标签、只有 AI 文档时，标签条照样渲染', () => {
    useUiStore.setState({ openWorkflowTabs: [] });
    useUiStore.getState().openAiEditor('dev-1', null, A);
    render(<GraphTabs />);

    expect(screen.getByText('AI 识别 · 新建')).toBeInTheDocument();
  });
});

describe('图栏与标签的接线（GraphPane）', () => {
  beforeEach(() => {
    useUiStore.setState({ openWorkflowTabs: [], startPageOpen: false });
    useSessionStore.setState({
      currentWorkflow: null,
      switchingWorkflow: false,
      switchingWorkflowRoot: '',
      holdRunningDuringSwitch: false,
      running: {},
      runningWorkflowRoots: {},
    });
    useLibraryStore.setState({
      workflows: [{ name: '斗技', root: A, nodes: 0, edges: 0, recognizers: 0, templates: 0, modified: 0 }],
    });
  });

  it('启动时停在开始页（最近 / 历史），不替用户自动开图', () => {
    useUiStore.setState({ openWorkflowTabs: [], startPageOpen: true });
    useSessionStore.setState({
      currentWorkflow: workflowInfo(A),
      switchWorkflow: vi.fn(() => Promise.resolve()),
    });
    render(<GraphPane />);

    expect(useUiStore.getState().openWorkflowTabs).toEqual([]);
    expect(screen.getByText('打开工作区')).toBeInTheDocument();
    expect(screen.getByText('历史')).toBeInTheDocument();
  });

  it('已经开着标签时，当前那张一定在标签条里', () => {
    useUiStore.setState({ openWorkflowTabs: [A] });
    useSessionStore.setState({
      currentWorkflow: workflowInfo(A),
      switchWorkflow: vi.fn(() => Promise.resolve()),
    });
    render(<GraphPane />);

    expect(useUiStore.getState().openWorkflowTabs).toEqual([A]);
    expect(screen.getByText('斗技')).toBeInTheDocument(); // 标签条在中间栏面板头
    expect(screen.queryByText('打开工作区')).not.toBeInTheDocument();
  });

  it('全局配置贴在画布右侧，不挤进控制台、也不占详情那一行', () => {
    useUiStore.setState({ openWorkflowTabs: [A], flowGlobalSettingsOpen: true, flowDockOpen: true });
    useSessionStore.setState({
      currentWorkflow: workflowInfo(A),
      switchWorkflow: vi.fn(() => Promise.resolve()),
    });
    render(<GraphPane />);

    const drawer = screen.getByTestId('flow-global-settings-drawer');
    // 贴在画布右侧（中间栏里和画布并排），中间栏不再有下方控制台面板
    expect(drawer).toBeInTheDocument();
    expect(screen.queryByTestId('dock-tab-console')).toBeNull();
    expect(screen.getByTestId('flow-canvas-wrap')).toBeInTheDocument();
  });

  it('全部关掉 → 画布盖一层开始页；点「最近」里那条还能把它开回来（不是死路）', async () => {
    const user = userEvent.setup();
    useUiStore.setState({ openWorkflowTabs: [A] });
    useSessionStore.setState({
      currentWorkflow: workflowInfo(A),
      // 真实现会在 switchWorkflow 里 openWorkflowTab；这里只验"点一下能开回来"这条链路
      switchWorkflow: vi.fn((root: string) => {
        useUiStore.getState().openWorkflowTab(root);
        return Promise.resolve();
      }),
    });
    // 标签条在中间栏面板头（GraphPane 内部），关掉后画布盖开始页
    render(<GraphPane />);

    await user.click(screen.getByTitle('关闭这个标签（只是关掉界面，文件还在）'));
    expect(screen.getByText('打开工作区')).toBeInTheDocument();
    expect(screen.getByText('最近')).toBeInTheDocument();
    expect(screen.getByText('历史')).toBeInTheDocument();

    await user.click(screen.getByText('斗技'));
    expect(useUiStore.getState().openWorkflowTabs).toEqual([A]);
    expect(screen.queryByText('打开工作区')).not.toBeInTheDocument();
  });
});

it('opens training beside workflow tabs and retains it when selecting the workflow', async () => {
  trainingStore.setState({ documents: [{ id: 'one', name: '训练甲' }, { id: 'two', name: '训练乙' }], selectedId: 'one', rows: [{ id: 'one', name: '训练甲', images: 0, boxes: 0 }, { id: 'two', name: '训练乙', images: 0, boxes: 0 }], busy: false });
  navigationStore.setState({ documents: [{ id: 'default', name: '导航甲', projectId: 'default', draft: false }, { id: 'two', name: '导航乙', projectId: 'default', draft: false }], selectedId: 'default' });
  useWorkspaceModeStore.setState({ mode: 'training' });
  setup([A], A);
  const training = screen.getByRole('tab', { name: /训练甲/ });
  expect(training).toHaveAttribute('aria-selected', 'true');
  await userEvent.click(screen.getByRole('tab', { name: /斗技/ }).querySelector('button')!);
  expect(useWorkspaceModeStore.getState().mode).toBeNull();
  expect(training).toHaveAttribute('aria-selected', 'false');
  await userEvent.click(training.querySelector('button')!);
  expect(useWorkspaceModeStore.getState().mode).toBe('training');
  const second = screen.getByRole('tab', { name: /训练乙/ });
  await userEvent.click(second.querySelector('button')!);
  expect(trainingStore.getState().selectedId).toBe('two');
  expect(training).toHaveAttribute('aria-selected', 'false');
  expect(second).toHaveAttribute('aria-selected', 'true');
  const navigation = screen.getByRole('tab', { name: /导航甲/ });
  await userEvent.click(navigation.querySelector('button')!);
  expect(useWorkspaceModeStore.getState().mode).toBe('map');
  expect(training).toHaveAttribute('aria-selected', 'false');
  expect(navigation).toHaveAttribute('aria-selected', 'true');
  const otherNavigation = screen.getByRole('tab', { name: /导航乙/ });
  await userEvent.click(otherNavigation.querySelector('button')!);
  expect(navigationStore.getState().selectedId).toBe('two');
  expect(otherNavigation).toHaveAttribute('aria-selected', 'true');
  expect(navigation).toHaveAttribute('aria-selected', 'false');
  act(() => navigationStore.setState({ documents: [], selectedId: null }));
  act(() => { trainingStore.setState({ documents: [], selectedId: null }); useWorkspaceModeStore.setState({ mode: null }); });
});
