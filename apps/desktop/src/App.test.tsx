import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from '@/App';
import { applyLayoutPreset, LAYOUT_PRESETS, resetLayouts } from '@/layout/shell/layout-specs';
import { useDeviceStore } from '@/stores/device.store';
import { useEngineStore } from '@/stores/engine.store';
import { useSessionStore } from '@/stores/session.store';
import { useUiStore } from '@/stores/ui.store';
import { useSidebarViewStore } from '@/stores/sidebar-view.store';

// 渲染测试不启动 Tauri：只验证主壳真的能挂载，且空态有明确引导
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(() => Promise.resolve({})) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(() => Promise.resolve(() => undefined)) }));

beforeEach(() => {
  // 主壳测试关注加载完成后的工作台；启动门禁本身在 AppStartupScreen.test.tsx 里测。
  useEngineStore.setState({ status: 'ready', info: 'engine test', notifications: [], missingMethods: [] });
  // 布局状态跨用例会残留（比如上一条切到「模块」Tab），每个用例从默认面板状态开始
  useUiStore.setState({
    leftPaneOpen: true,
    rightPaneOpen: true,
    materialOpen: true,
    flowDockOpen: false,
    flowDockTab: 'console',
    dockOpen: false,
    dockTab: 'events',
  });
  useSidebarViewStore.setState({ view: 'workspace' });
});

function openMaterialsTab(): void {
  fireEvent.click(screen.getByRole('tab', { name: '素材' }));
}

describe('主壳渲染', () => {
  it('顶部条、三栏、底栏都在；中间那栏是当前工作流', () => {
    render(<App />);

    // 顶部条 = 设备标签 + 窗口菜单 + 面板显隐 + 引擎状态
    expect(screen.getByRole('button', { name: '收起左侧栏' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '收起中间栏' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '展开控制台抽屉' })).toBeInTheDocument();
    // 右栏常驻：只放「工作区」项目树；详情在工作流画布右侧
    expect(screen.getByRole('button', { name: '收起右侧栏' })).toBeInTheDocument();
    expect(screen.getByTestId('right-column-workspace')).toBeInTheDocument();
    // UE 式「窗口」菜单：面板显隐 / 日志 / 布局 / 全屏都收在这里；
    // 不再单独占一排，也没有独立的「布局」按钮
    expect(screen.getByTestId('window-menu-button')).toBeInTheDocument();
    expect(screen.queryByText('布局')).toBeNull();
    expect(screen.queryByText('录制')).not.toBeInTheDocument();
    expect(screen.getByText('画面')).toBeInTheDocument();
    // 头部：菜单栏；没有已连接设备时不再多占一行设备标签栏
    expect(screen.queryByTestId('screen-device-strip')).toBeNull();
    expect(screen.getByTestId('menu-bar')).toBeInTheDocument();
    expect(screen.queryByTestId('main-toolbar')).toBeNull();
    expect(screen.getByTestId('flow-canvas-wrap')).toBeInTheDocument();
    // 「添加设备」在画面面板头，紧挨「画面」标题
    const screenHeader = document.querySelector<HTMLElement>('.dv-tab[data-tab-panel-id="screen"]');
    expect(screenHeader).not.toBeNull();
    expect(within(screenHeader!).getByRole('button', { name: '添加设备' })).toBeInTheDocument();
    // 没有已连接设备时不展示任何设备工具（控制 / 映射 / OCR / 电源 / 更多）
    for (const name of ['控制', '映射', 'OCR', '电源', '更多画面工具']) {
      expect(within(screenHeader!).queryByRole('button', { name })).toBeNull();
    }    // 不再有「界面图 / 步骤链」那种来回切的模式
    expect(screen.queryByText('步骤链')).toBeNull();
    // 右栏 = 工作区（项目树）；素材是右栏图标栏里的一个页签
    expect(screen.getByTestId('right-column-workspace')).toBeInTheDocument();
    expect(document.querySelector('.dv-tab[data-tab-panel-id="materials"]')).toBeNull();
    expect(screen.getByRole('tab', { name: '素材' })).toBeInTheDocument();
    expect(screen.getByText('事件流')).toBeInTheDocument();

    // 底栏指标
    expect(screen.getByText('tick')).toBeInTheDocument();
    expect(screen.getByText('fps')).toBeInTheDocument();
  });

  it('画面面板头的「添加设备」入口打开设备弹层', async () => {
    const user = userEvent.setup();
    useUiStore.setState({ devicePopoverOpen: false });
    render(<App />);

    const header = document.querySelector<HTMLElement>('.dv-tab[data-tab-panel-id="screen"]');
    expect(header).not.toBeNull();
    await user.click(within(header!).getByRole('button', { name: '添加设备' }));
    expect(useUiStore.getState().devicePopoverOpen).toBe(true);
  });

  it('没有设备时首屏给出三步引导，不再出现假设备', () => {
    render(<App />);

    expect(screen.getByText('还没有连接设备')).toBeInTheDocument();
    expect(screen.getByText(/点下面列表里的一台设备/)).toBeInTheDocument();
    expect(screen.queryByText('SM-G9980')).not.toBeInTheDocument();
    expect(screen.queryByText('MuMu Player 12')).not.toBeInTheDocument();
  });
});

describe('可拖拽布局（回归：以前只有左右能拖，上下拖不动）', () => {
  it('横向与纵向都有分隔线：三栏拖宽度，栏内拖高度', () => {
    render(<App />);

    // 自由停靠由 Dockview sash 拖动分组尺寸，不再使用固定三栏 Group separator。
    const workspace = document.querySelector('.workspace-dock-view');
    expect(workspace).toBeInTheDocument();
    const vertical = workspace!.querySelectorAll('.dv-split-view-container.dv-horizontal > .dv-sash-container > .dv-sash');
    expect(vertical.length).toBeGreaterThan(0);
    // 画面、工作流、工作区独立拥有可拖拽的标签，而非嵌套标题。
    for (const id of ['screen', 'editor', 'workspace']) {
      expect(workspace!.querySelector(`.dv-tab[data-tab-panel-id="${id}"]`)).toHaveAttribute('tabindex');
    }
    // 打开运行日志后面板出现上下分栏，高度同样可拖。
    fireEvent.click(screen.getByRole('button', { name: '运行日志' }));
    expect(
      workspace!.querySelectorAll('.dv-split-view-container.dv-vertical > .dv-sash-container > .dv-sash').length,
    ).toBeGreaterThan(0);
  });

  it('画面与工作区独立停靠；素材在右栏页签；运行日志不重复嵌入画布', () => {
    render(<App />);

    expect(screen.getByText('画面')).toBeInTheDocument();
    expect(document.querySelector('.dv-tab[data-tab-panel-id="materials"]')).toBeNull();
    expect(screen.queryByTestId('content-browser-collapse')).toBeNull();
    expect(screen.queryByTestId('flow-run-log-toggle')).toBeNull();
    // 运行日志由底栏入口打开独立停靠面板，不再重复画布内嵌标题。
    expect(screen.getByRole('button', { name: '运行日志' })).toBeInTheDocument();
    expect(document.querySelector('.dv-tab[data-tab-panel-id="screen"]')).toHaveTextContent('画面');
    expect(document.querySelector('.dv-tab[data-tab-panel-id="workspace"]')).toHaveTextContent('工作区');
    // 右栏：工作区树；模块 Palette 在画布左侧（没开工作流时不出现）
    expect(screen.getByTestId('right-column-workspace')).toBeInTheDocument();
    expect(screen.queryByTestId('right-palette-toggle')).toBeNull();
    expect(screen.queryByText('阈值拖动即时重算当前帧分数')).toBeNull();
  });

  it('右栏常驻工作区：只显示项目树，不出现详情空态', () => {
    render(<App />);

    expect(useUiStore.getState().rightPaneOpen).toBe(true);
    expect(screen.getByTestId('right-column-workspace')).toBeInTheDocument();
    expect(screen.queryByText(/点画布上的模块/)).toBeNull();
    expect(screen.queryByText('选择一个模块')).toBeNull();
    expect(screen.queryByText('保存到脚本')).not.toBeInTheDocument();
  });

  it('布局预设仍能逐个应用（面板 id 与预设对不上会在这里炸）；顶部条改用手动面板开关', async () => {
    const user = userEvent.setup({ applyAccept: false });
    useUiStore.setState({ leftPaneOpen: true, editorPaneOpen: true, dockOpen: false, rightPaneOpen: true });
    render(<App />);

    // 预设入口已从顶部条移除，但预设本身必须和真实挂载的分组对得上：
    // setLayout 会校验「key 数 = 面板数」，面板 id 少一个/多一个都会抛错。
    for (const preset of LAYOUT_PRESETS) {
      expect(() => applyLayoutPreset(preset)).not.toThrow();
    }
    expect(() => resetLayouts()).not.toThrow();
    expect(screen.queryByText('布局')).toBeNull();

    // 顶部条的面板开关 = 左栏 / 控制台抽屉 / 右栏
    expect(useUiStore.getState().leftPaneOpen).toBe(true);
    await user.click(screen.getByRole('button', { name: '收起左侧栏' }));
    expect(useUiStore.getState().leftPaneOpen).toBe(false);
    expect(useUiStore.getState().editorPaneOpen).toBe(true);
    await user.click(screen.getByRole('button', { name: '收起中间栏' }));
    expect(useUiStore.getState().editorPaneOpen).toBe(false);
    await user.click(screen.getByRole('button', { name: '展开中间栏' }));
    expect(useUiStore.getState().editorPaneOpen).toBe(true);
    await user.click(screen.getByRole('button', { name: '展开控制台抽屉' }));
    expect(useUiStore.getState()).toMatchObject({ dockOpen: true, dockTab: 'console' });
    // 右栏默认打开（工作区常驻）：收起再展开
    expect(useUiStore.getState().rightPaneOpen).toBe(true);
    await user.click(screen.getByRole('button', { name: '收起右侧栏' }));
    expect(useUiStore.getState().rightPaneOpen).toBe(false);
    await user.click(screen.getByRole('button', { name: '展开右侧栏' }));
    expect(useUiStore.getState().rightPaneOpen).toBe(true);

    // 恢复默认面板显隐，后面的用例还要用到画面/右栏
    useUiStore.setState({ leftPaneOpen: true, dockOpen: false, rightPaneOpen: true });
  });
});

describe('画面栏渲染（回归：曾经连上了也不出图）', () => {
  it('设备已连接且收到帧时，画面栏一定渲染出 img', () => {
    useDeviceStore.setState({
      devices: [
        {
          id: 'android:3387980',
          name: 'OPPO A57',
          uri: 'Android:///?serial=3387980',
          kind: 'android',
          status: 'connected',
          resolution: [720, 1280],
          fps: 14,
        },
      ],
      activeId: 'android:3387980',
      gridView: false,
    });
    useSessionStore.setState({
      frames: {
        'android:3387980': {
          imageUrl: 'blob:gamepilot/frame',
          index: 42,
          resolution: [720, 1280],
          node: 'home',
          pending: null,
          tick: 42,
          fps: 14,
          captureMs: 0.3,
          detections: [],
          ts: Date.now(),
        },
      },
      links: { 'android:3387980': { channel: 'scrcpy', note: 'scrcpy 720×1280' } },
    });

    render(<App />);

    const image = screen.getByAltText('OPPO A57 实时画面');
    expect(image).toBeInTheDocument();
    expect(image).toHaveAttribute('src', 'blob:gamepilot/frame');
    // 底栏要显示通道，方便一眼看出走的哪条路
    expect(screen.getByText('scrcpy')).toBeInTheDocument();
  });

  it('帧率只在底栏指标行与画面浮层各一处', () => {
    useDeviceStore.setState({
      devices: [
        {
          id: 'android:3387980',
          name: 'OPPO A57',
          uri: 'Android:///?serial=3387980',
          kind: 'android',
          status: 'connected',
          resolution: [720, 1280],
          fps: 14,
        },
      ],
      activeId: 'android:3387980',
      gridView: false,
    });
    useSessionStore.setState({
      frames: {
        'android:3387980': {
          imageUrl: 'blob:gamepilot/frame',
          index: 42,
          resolution: [720, 1280],
          node: 'home',
          pending: null,
          tick: 42,
          fps: 14,
          captureMs: 0.3,
          detections: [],
          ts: Date.now(),
        },
      },
      links: { 'android:3387980': { channel: 'scrcpy', note: 'scrcpy 720×1280' } },
    });

    const { container } = render(<App />);

    /*
     * 用户反馈"这么多地方都在显示 fps，有一个地方就行"：
     * 曾经同时有 5 处 —— 设备标签、多开格子头部、格子脚部、单画面左下浮层、底栏。
     * 现在保留 2 处：底栏指标行（全局一眼）与画面左下浮层（浮层按新要求用 fps
     * 替代了常驻帧号，帧号/capture 收进 title）。其余 3 处不许再长回来。
     */
    // 只看叶子节点（指标行是 "外层 span > [标签 span, 数值 span]"，外层也会匹配到）
    const leaves = Array.from(container.querySelectorAll<HTMLElement>('span')).filter(
      (node) => node.children.length === 0,
    );
    const mentions = leaves.map((node) => node.textContent ?? '').filter((text) => /fps/i.test(text));
    expect(mentions).toHaveLength(2);
    expect(mentions).toEqual(expect.arrayContaining(['fps', 'fps 14.0 · 720×1280']));
  });

  it('设备导航键贴在画面下方；标题栏保留控制与电源；录制工具在右栏素材页', () => {
    // 这条用例要验证"有活动设备但未建立会话"：显式写前置状态，不能继承上一条测试的 session。
    useDeviceStore.setState({
      activeId: 'android:3387980',
      devices: [
        {
          id: 'android:3387980',
          name: 'OPPO A57',
          uri: 'Android:///?serial=3387980',
          kind: 'android',
          status: 'connected',
          resolution: [720, 1280],
          fps: 14,
        },
      ],
    });
    useSessionStore.setState({ ready: {} });
    render(<App />);
    openMaterialsTab();

    const bar = screen.getByTestId('device-controls');
    // 画面标题和动作整体移入可拖拽 Dock 标签；导航键不再占标题栏，而是贴在画面下方。
    const header = document.querySelector<HTMLElement>('.dv-tab[data-tab-panel-id="screen"]');
    expect(header).toBeInTheDocument();
    expect(header).not.toContainElement(bar);
    const footer = screen.getByTestId('screen-footer');
    expect(footer).toContainElement(bar);
    expect(footer).toContainElement(screen.getByTestId('frame-overlay'));
    // 面板头分两排：上排「画面」标题 + 设备标签 + 添加设备，下排只剩功能按钮
    expect(screen.queryByTestId('main-toolbar')).toBeNull();
    const strip = within(header!).getByTestId('screen-device-strip');
    // 上排（设备）和下排（功能）是两块，中间有 1px 分割线
    expect(strip).toHaveClass('border-b', 'border-line');
    // 配色：上排标签条是较浅的 panel，下排功能行是更深的 canvas
    expect(strip).toHaveClass('bg-panel');
    expect(strip).not.toHaveClass('bg-canvas');
    const stripScroll = within(strip).getByTestId('screen-device-strip-scroll');
    expect(stripScroll).toHaveClass('overflow-x-auto');
    // 标签多到溢出时滚动条不占高度（隐藏滚动条，仍可横向滚动）
    expect(stripScroll).toHaveClass('[scrollbar-width:none]', '[&::-webkit-scrollbar]:hidden');
    expect(stripScroll).not.toHaveClass('[scrollbar-width:thin]');
    const inlineTabs = within(strip).getByTestId('device-tabs-inline');
    expect(within(inlineTabs).getByTestId('device-tab-android:3387980')).toHaveTextContent('OPPO A57');
    // 标题栏里不再重复「N 台已连接」计数文字，标签本身就是列表
    expect(within(inlineTabs).queryByText(/台已连接/)).toBeNull();
    // ＋ 在上排标签条里，但固定在滚动区外：标签再多也不会被滚走，也不在功能按钮那一排
    const addButton = within(strip).getByRole('button', { name: '添加设备' });
    expect(addButton).toBeInTheDocument();
    expect(stripScroll).not.toContainElement(addButton);
    expect(within(strip).getByTestId('screen-strip-add')).toContainElement(addButton);
    expect(within(header!).getByTestId('screen-header-actions')).not.toContainElement(addButton);
    // 展开按钮在标签条最右侧（和标签同一排，不属于功能区）：展开画面面板占满停靠区，不是系统全屏
    const expandButton = within(strip).getByRole('button', { name: '展开画面' });
    expect(expandButton).toHaveAttribute('data-testid', 'screen-expand');
    expect(expandButton).not.toHaveAttribute('title', expect.stringContaining('全屏'));
    expect(strip.lastElementChild).toBe(expandButton);
    expect(within(header!).getByTestId('screen-header-actions')).not.toContainElement(expandButton);
    // 多开（含分列菜单）也在上排标签条里，紧挨在展开按钮左边，不再占下排功能区
    const gridButton = within(strip).getByTestId('grid-split-button');
    expect(expandButton.previousElementSibling).toBe(gridButton);
    expect(within(strip).getByTestId('grid-toggle')).toHaveTextContent(/^多开/);
    expect(within(strip).getByTestId('grid-columns-menu')).toBeInTheDocument();
    expect(within(header!).getByTestId('screen-header-actions')).not.toContainElement(gridButton);    const twoRows = strip.parentElement!;
    expect(twoRows).toHaveClass('flex', 'flex-col');
    const toolRow = twoRows.children[1] as HTMLElement;
    expect(toolRow).not.toContainElement(strip);
    expect(toolRow).toHaveClass('bg-canvas');
    expect(toolRow).not.toHaveClass('bg-panel');
    const headerActions = within(header!).getByTestId('screen-header-actions');
    expect(toolRow).toContainElement(headerActions);
    expect(strip).not.toContainElement(headerActions);
    expect(within(strip).queryByRole('button', { name: '控制' })).toBeNull();
    // 「画面」标题也在上排（标签前面），下排只剩功能按钮
    expect(within(strip).getByTestId('screen-strip-title')).toHaveTextContent('画面');
    expect(toolRow).not.toHaveTextContent('画面');
    // 「添加屏幕」收进右侧的 ⋮ 菜单；下方不再有独立的「屏幕 ● 主屏 …」一行
    const more = within(header!).getByRole('button', { name: '更多画面工具' });
    fireEvent.click(more);
    expect(
      within(screen.getByRole('menu', { name: '更多画面工具' })).getByRole('menuitem', { name: '添加屏幕' }),
    ).toBeInTheDocument();
    fireEvent.click(more);
    expect(screen.queryByTestId('emulator-display-tabs')).toBeNull();
    expect(within(header!).getByText('画面')).toBeInTheDocument();
    expect(screen.queryByTestId('screen-viewport-tools')).toBeNull();
    expect(screen.queryByTestId('content-browser-header')).toBeNull();

    // 画面下方脚栏：帧信息在左、导航键居中（纯图标，不带文字）、提示在右
    expect(footer).toHaveClass('grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]');
    expect(footer.children[1]).toContainElement(bar);
    for (const label of ['返回', '桌面', '最近任务']) {
      expect(within(bar).getByRole('button', { name: label })).toBeInTheDocument();
      expect(within(bar).queryByText(label)).toBeNull();
    }
    expect(screen.getByTestId('device-control-hint')).toHaveTextContent('未连接');
    // 开关和电源都不是导航键
    expect(within(bar).queryByText('控制')).not.toBeInTheDocument();
    expect(within(bar).queryByText('录操作')).not.toBeInTheDocument();
    expect(within(bar).queryByText('电源')).not.toBeInTheDocument();

    // 会话还没就绪时按键是灰的，并把原因写在 title 里（不是点了没反应）
    const back = within(bar).getByRole('button', { name: '返回' });
    expect(back).toBeDisabled();
    expect(back).toHaveAttribute('title', expect.stringContaining('未连接'));

    // 控制、多开、电源保留在画面标题栏，不混入素材录制工具。
    expect(within(header!).getByText('控制')).toBeInTheDocument();
    expect(within(header!).getByText('电源')).toBeInTheDocument();
    expect(within(header!).queryByTestId('record-marquee')).toBeNull();
    expect(within(header!).queryByTestId('record-action')).toBeNull();

    // 录制工具（框选 / 点选 / 录操作）统一放在画面栏「素材区」头部右侧（全部为图标按钮）
    // 设备未连接时三个录制按钮均禁用并提示未连接原因
    for (const testId of ['record-marquee', 'record-pick', 'record-action']) {
      const btn = screen.getByTestId(testId);
      expect(btn).toBeInTheDocument();
      expect(btn).toBeDisabled();
      expect(btn).toHaveAttribute('title', expect.stringContaining('未连接'));
    }
  });

  it('画面功能区左侧显示当前设备启动的工作流名字', () => {
    const device = {
      id: 'android:3387980',
      name: 'OPPO A57',
      uri: 'Android:///?serial=3387980',
      kind: 'android' as const,
      status: 'connected' as const,
      resolution: [720, 1280] as const,
      fps: 14,
    };
    useDeviceStore.setState({ activeId: device.id, devices: [device] });
    useSessionStore.setState({
      ready: {},
      runningWorkflowRoots: { [device.id]: ['/p/甲/斗技'] },
    });
    try {
      render(<App />);
      openMaterialsTab();
      const header = document.querySelector<HTMLElement>('.dv-tab[data-tab-panel-id="screen"]')!;
      const label = within(header).getByTestId('screen-run-label');
      expect(label).toHaveTextContent('运行中');
      expect(label).toHaveTextContent('斗技');
      // 在下排功能区左侧，和功能按钮同一行，不在上排标签条里
      expect(within(header).getByTestId('screen-device-strip')).not.toContainElement(label);
      const actions = within(header).getByTestId('screen-header-actions');
      expect(actions).not.toContainElement(label);
      expect(label.parentElement?.parentElement).toBe(actions.parentElement);
    } finally {
      useSessionStore.setState({ runningWorkflowRoots: {} });
    }
  });

  it('框选 / 点选 / 录操作三者互斥，不能同时开启', () => {
    useDeviceStore.setState({ activeId: 'android:3387980' });
    useSessionStore.setState({
      ready: { 'android:3387980': true },
      currentWorkflow: {
        root: '/p/甲/斗技',
        graphPath: '/p/甲/斗技/graph.json',
        nodes: 0,
        edges: 0,
        recognizers: 0,
        templates: 0,
      },
    });
    render(<App />);
    openMaterialsTab();

    const marqueeBtn = screen.getByTestId('record-marquee');
    const pickBtn = screen.getByTestId('record-pick');
    const actionBtn = screen.getByTestId('record-action');

    fireEvent.click(marqueeBtn);
    expect(useUiStore.getState().recordMode).toBe('marquee');
    expect(useUiStore.getState().recordActionMode).toBe(false);

    fireEvent.click(actionBtn);
    expect(useUiStore.getState().recordActionMode).toBe(true);
    expect(useUiStore.getState().recordMode).toBe('off');

    fireEvent.click(pickBtn);
    expect(useUiStore.getState().recordMode).toBe('pick');
    expect(useUiStore.getState().recordActionMode).toBe(false);
  });

  it('框选 / 点选 / 录操作：点到画面和工具栏以外（或 Esc）就关掉', () => {
    useDeviceStore.setState({ activeId: 'android:3387980' });
    useSessionStore.setState({
      ready: { 'android:3387980': true },
      currentWorkflow: {
        root: '/p/甲/斗技',
        graphPath: '/p/甲/斗技/graph.json',
        nodes: 0,
        edges: 0,
        recognizers: 0,
        templates: 0,
      },
    });
    render(<App />);
    openMaterialsTab();

    const marqueeBtn = screen.getByTestId('record-marquee');
    fireEvent.click(marqueeBtn);
    expect(useUiStore.getState().recordMode).toBe('marquee');

    fireEvent.pointerDown(marqueeBtn);
    expect(useUiStore.getState().recordMode).toBe('marquee');

    fireEvent.pointerDown(screen.getByTestId('flow-canvas-wrap'));
    expect(useUiStore.getState().recordMode).toBe('off');

    fireEvent.click(screen.getByTestId('record-action'));
    expect(useUiStore.getState().recordActionMode).toBe(true);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(useUiStore.getState().recordActionMode).toBe(false);
  });
});
