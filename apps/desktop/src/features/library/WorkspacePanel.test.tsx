/**
 * 工作区面板（浮层）的交互 —— 契约 v4 §3.2。
 *
 * 形态是「工作区（文件夹）› 工作流（= 一张状态图）」：
 * 1. **添加工作区是一步**：挑中文件夹 → 直接 `workspace.add`（显示名默认取文件夹名，之后可改）；
 *    从 Finder 拖文件夹进来走同一条路（webview 拖拽事件给的是真实路径）；
 * 2. **挑文件夹有手输兜底**：原生对话框在 vitest 里必然拿不到（没有 Tauri），
 *    所以这里不 mock `native-dialog`，验证"退回手输绝对路径 + 添加这个工作区"真的能用；
 * 3. **点工作区名字 = 切过去**（幂等 `workspace.add`），不再是那个叫「打开」的按钮；
 *    **行尾的 ＋ = 在这个工作区里新建工作流**（先起名，提交了才建）；
 * 4. **移除两个入口都有**：`deleteFiles:true`（真删除，不可恢复，确认文案要写明）
 *    与 `deleteFiles:false`（只从列表移除，不动文件），都走行内二次确认；
 * 5. ⌘O 触发同一个添加流程；列表/搜索/相对时间按截图走，全程没有 原生 prompt。
 */
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { pickDirectory } from '@/lib/window/native-dialog';
import { WorkspacePanel } from '@/features/library/WorkspacePanel';
import {
  workflowCreate,
  workflowDelete,
  workflowDuplicate,
  workflowRename,
  workspaceAdd,
  workspaceList,
  workspaceRemove,
  type WorkflowSummary,
} from '@/lib/rpc';
import { useDeviceStore } from '@/stores/device.store';
import { useEngineStore } from '@/stores/engine.store';
import { useLibraryStore } from '@/stores/library.store';
import { useSessionStore } from '@/stores/session.store';
import { useToastStore } from '@/stores/toast.store';

const { WS_A, WS_B, WS_GONE, RECOMMENDED, WORKFLOWS, WORKSPACES, replies } = vi.hoisted(() => {
  const NOW = Math.floor(Date.now() / 1000);
  const WS_A = '/Users/me/game-a';
  const WS_B = '/Users/me/game-b';
  const WS_GONE = '/Users/me/gone';
  const RECOMMENDED = '/repo/workspaces/默认';

  const WORKFLOWS = [
    {
      name: '斗技',
      root: `${WS_A}/斗技`,
      nodes: 3,
      edges: 2,
      recognizers: 4,
      templates: 5,
      modified: NOW - 5,
      type: 'flow' as const,
    },
    {
      name: '御魂',
      root: `${WS_A}/御魂`,
      nodes: 5,
      edges: 4,
      recognizers: 2,
      templates: 2,
      modified: NOW - 600,
      type: 'policy' as const,
    },
    {
      name: '14234',
      root: `${WS_A}/14234`,
      nodes: 0,
      edges: 0,
      recognizers: 0,
      templates: 0,
      modified: NOW - 2 * 3600,
      type: 'jev' as const,
    },
    {
      // 老引擎没有 type：行上的小标签按「流程」兜底
      name: '老流程',
      root: `${WS_A}/老流程`,
      nodes: 1,
      edges: 0,
      recognizers: 0,
      templates: 0,
      modified: NOW - 15 * 86400,
    },
  ];

  const WORKSPACES = [
    { name: '我的工作区', root: WS_A, active: true, exists: true },
    { name: 'game-b', root: WS_B, active: false, exists: true },
  ];

  // 每个用例可以改这个（例如 active null 的空配置）
  const replies = {
    list: {
      active: WS_A as string | null,
      recommended: RECOMMENDED,
      items: WORKSPACES as unknown[],
    },
    // 每个工作区 `workspace.tree {root}` 的返回（侧栏同时展开多个工作区）
    trees: { [WS_A]: WORKFLOWS, [WS_B]: [] } as Record<string, readonly WorkflowSummary[]>,
  };

  return { WS_A, WS_B, WS_GONE, RECOMMENDED, WORKFLOWS, WORKSPACES, replies };
});

vi.mock('@/lib/rpc', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/lib/rpc');
  const tree = { root: WS_A, workflows: WORKFLOWS };
  return {
    ...actual,
    devLog: vi.fn(),
    workspaceList: vi.fn(() => Promise.resolve(replies.list)),
    workspaceTree: vi.fn((root?: string) =>
      Promise.resolve({ root: root ?? WS_A, workflows: replies.trees[root ?? WS_A] ?? [] }),
    ),
    workspaceAdd: vi.fn(() =>
      Promise.resolve({ root: WS_B, name: 'game-b', current: '', tree, items: WORKSPACES }),
    ),
    workspaceRemove: vi.fn(() =>
      Promise.resolve({
        active: WS_A,
        current: '',
        tree,
        removed: WS_B,
        items: [WORKSPACES[0]],
      }),
    ),
    workflowCreate: vi.fn(() =>
      Promise.resolve({ created: `${WS_A}/新工作流`, current: `${WS_A}/新工作流`, items: WORKFLOWS }),
    ),
    workflowRename: vi.fn(() => Promise.resolve({ root: `${WS_A}/x`, current: '', items: WORKFLOWS })),
    workflowDuplicate: vi.fn(() => Promise.resolve({ created: `${WS_A}/x`, current: '', items: WORKFLOWS })),
    workflowDelete: vi.fn(() => Promise.resolve({ removed: `${WS_A}/斗技`, current: '', items: WORKFLOWS })),
    workflowExport: archive.workflowExport,
    workflowImport: archive.workflowImport,
    projectGet: vi.fn(() =>
      Promise.resolve({ root: '', graphPath: '', nodes: 0, edges: 0, recognizers: 0, templates: 0 }),
    ),
    graphGet: vi.fn(() =>
      Promise.resolve({ version: 1, defaults: {}, recognizers: {}, nodes: [], edges: [] }),
    ),
  };
});

/**
 * webview 的拖拽事件（真实路径）：把回调抓出来，测试里直接喂事件。
 * `vi.hoisted` 是必须的 —— `vi.mock` 会被提升到文件顶部。
 */
const drop = vi.hoisted(() => ({ handler: null as null | ((event: { payload: unknown }) => void) }));
vi.mock('@tauri-apps/api/webview', () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: (handler: (event: { payload: unknown }) => void) => {
      drop.handler = handler;
      return Promise.resolve(() => undefined);
    },
  }),
}));

/** 原生保存/打开文件夹 + 工作流压缩包 RPC：这里只验证按钮接上了，能力本身由各自单测覆盖 */
const archive = vi.hoisted(() => ({
  pickSavePath: vi.fn(),
  revealPath: vi.fn(() => Promise.resolve(true)),
  pickFileResult: vi.fn(),
  workflowExport: vi.fn(),
  workflowImport: vi.fn(),
}));
vi.mock('@/lib/window/native-export', () => ({
  pickSavePath: archive.pickSavePath,
  revealPath: archive.revealPath,
}));
vi.mock('@/lib/window/native-dialog', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/lib/window/native-dialog');
  // 只替掉「选文件」；「选目录」保持真实（jsdom 里必然 unavailable → 面板走手输兜底，已有用例依赖它）
  return { ...actual, pickFileResult: archive.pickFileResult };
});

/** 区域是**常驻内容**（不再是浮层）：直接渲染，没有"打开/关闭"这回事 */
function Harness(): ReactNode {
  return <WorkspacePanel />;
}

const switchWorkflow = vi.fn((): Promise<void> => Promise.resolve());

describe('工作区区域（右栏 Tab 的本体内容）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useToastStore.setState({ toasts: [] });
    replies.list = { active: WS_A, recommended: RECOMMENDED, items: WORKSPACES };
    replies.trees = { [WS_A]: WORKFLOWS, [WS_B]: [] };
    useEngineStore.setState({ status: 'ready', missingMethods: [] });
    useLibraryStore.setState({
      workspaceRoot: WS_A,
      workflows: WORKFLOWS,
      workflowLists: { [WS_A]: WORKFLOWS, [WS_B]: [] },
      workspaces: WORKSPACES,
      recommendedWorkspace: RECOMMENDED,
      error: null,
    });
    // 区域要标出"当前这一条"工作流（点线 + 深灰底那条）
    switchWorkflow.mockClear();
    useSessionStore.setState({
      currentWorkflow: { root: `${WS_A}/斗技` } as never,
      switchWorkflow,
      syncCurrentWorkflow: () => Promise.resolve(),
      running: {},
      runningWorkflowRoots: {},
    } as never);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('列出所有工作区（当前那个也不高亮），当前工作区下面挂它的工作流 + 相对时间，底部固定「默认工作区」', async () => {
    render(<Harness />);

    // 头部四件套：标题 / 搜索 / 设置 / ＋（添加工作区 ⌘O）
    expect(screen.getByText('工作区')).toBeInTheDocument();
    expect(screen.getByTitle('搜索工作区与工作流（⌘F）')).toBeInTheDocument();
    expect(screen.getByTitle('工作区设置（路径、重命名、刷新列表）')).toBeInTheDocument();
    expect(screen.getByTestId('workspace-add')).toBeInTheDocument();

    // 列表：当前（我的工作区，名字是用户输的）+ 其他（game-b）
    expect(await screen.findByText('我的工作区')).toBeInTheDocument();
    expect(screen.getByText('game-b')).toBeInTheDocument();

    // 当前工作区下面的工作流列表（相对时间：modified 是 epoch 秒）
    expect(screen.getByText('斗技')).toBeInTheDocument();
    expect(screen.getByText('刚刚')).toBeInTheDocument();
    expect(screen.getByText('御魂')).toBeInTheDocument();
    expect(screen.getByText('10 分钟')).toBeInTheDocument();
    expect(screen.getByText('2 小时')).toBeInTheDocument();
    // 粒度到"天/月"就停（照参照图：15d / 1mo）
    expect(screen.getByText('15 天')).toBeInTheDocument();
    expect(screen.getAllByTestId('workspace-workflow-row')).toHaveLength(WORKFLOWS.length);

    // 底部那个固定的「默认工作区」已经删掉（它和列表里同名的目录重复，用户看到两个"默认"）
    expect(screen.queryByText('默认工作区')).not.toBeInTheDocument();
    // 面板里不该再出现「项目」当层级名
    expect(screen.queryByText('项目')).not.toBeInTheDocument();
  });

  it('标题不折行：右栏拖窄时「工作区」保持一行，「添加」只留 ＋', () => {
    render(<Harness />);

    // 标题栏是容器查询的容器：宽度看的是右栏自己，不是窗口
    const title = screen.getByText('工作区');
    expect(title.className).toContain('whitespace-nowrap');
    expect(title.parentElement?.className).toContain('@container');
    // 「添加」文字在窄容器里隐藏，只剩 ＋ 图标；按钮本身仍在（title 有完整名字）
    const add = screen.getByTestId('workspace-add');
    expect(add).toHaveTextContent('添加');
    expect(within(add).getByText('添加').className).toContain('@max-[200px]:hidden');
  });

  it('当前工作流的行带 aria-current（类型 logo 标成当前），其他行不带', async () => {
    render(<Harness />);
    await screen.findByText('斗技');

    const rows = screen.getAllByTestId('workspace-workflow-row');
    const currentRows = rows.filter((row) => row.getAttribute('aria-current') === 'true');
    expect(currentRows).toHaveLength(1);
    expect(currentRows[0]?.textContent).toContain('斗技');

    // 当前态跟着文件名前面的类型 logo 走：当前那条 data-current=true 且用品牌色，其余灰
    const icons = screen.getAllByTestId('workflow-type');
    expect(icons.filter((icon) => icon.dataset.current === 'true')).toHaveLength(1);
    expect(icons.filter((icon) => icon.dataset.current === 'false')).toHaveLength(WORKFLOWS.length - 1);
    expect(icons.find((icon) => icon.dataset.current === 'true')?.className).toContain('text-brand');
  });

  it('工作区行只是普通一行：没有当前态标记、也没有计数/装饰', async () => {
    render(<Harness />);

    const rows = await screen.findAllByTestId('workspace-row');
    expect(rows).toHaveLength(WORKSPACES.length);
    // 当前工作区"不高亮"是结构性约定：行上没有 aria-current（当前态由它下面的工作流行体现）
    for (const row of rows) {
      expect(row).not.toHaveAttribute('aria-current');
    }
    // 行里就是「箭头 + 文件夹 + 名字」（多出来的是悬停才显示的 ＋），不挂计数
    expect(rows[0]?.textContent).toBe('我的工作区');
    expect(rows[1]?.textContent).toBe('game-b');
  });

  it('工作流行只显示"类型 logo + 名字 + 相对时间"（不带节点数/边数，那是树里的）', async () => {
    render(<Harness />);
    await screen.findByText('斗技');

    const row = screen.getAllByTestId('workspace-workflow-row')[0];
    expect(row?.textContent).toBe('斗技刚刚');

    // 树里的 3/2 那种计数不该出现在面板
    expect(screen.queryByText('3/2')).not.toBeInTheDocument();
    expect(screen.queryByText('5/4')).not.toBeInTheDocument();
  });

  it('类型 logo 在文件名前面（像代码编辑器）；老引擎没有 type 的按「流程」兜底', async () => {
    render(<Harness />);
    await screen.findByText('斗技');

    const rows = screen.getAllByTestId('workspace-workflow-row');
    const icons = screen.getAllByTestId('workflow-type');
    expect(icons).toHaveLength(WORKFLOWS.length);
    // 图标就是行首元素，紧接着才是名字按钮（不是名字后面的徽标）
    for (const [index, row] of rows.entries()) {
      expect(row.firstElementChild?.firstElementChild).toBe(icons[index]);
      expect(row.firstElementChild?.children[1]?.tagName).toBe('BUTTON');
    }
    // 每种类型有自己的文件图标；老数据没有 type → flow
    expect(icons.map((icon) => icon.getAttribute('data-type'))).toEqual(['flow', 'policy', 'jev', 'flow']);
    // 图标本身不显示文字，完整类型名放 title（行很窄）
    expect(icons[0]?.textContent).toBe('');
    expect(icons[1]).toHaveAttribute('title', '行为树');
  });

  it('添加工作区一步到位：选了/输了文件夹就直接 workspace.add（名字交给引擎取文件夹名）', async () => {
    // 非 Tauri 环境（vitest）里原生对话框必然不可用 → pickDirectory 返回 null，走手输兜底
    expect(await pickDirectory()).toBeNull();

    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByTestId('workspace-add'));
    await user.type(await screen.findByPlaceholderText('/Users/me/Documents/game-a'), '/Users/me/game-c');
    await user.click(screen.getByRole('button', { name: '添加这个工作区' }));

    // 名字省略（undefined）= 引擎用文件夹名当显示名；没有"第二步输名字"这回事
    expect(workspaceAdd).toHaveBeenCalledWith('/Users/me/game-c', undefined, true);
    expect(screen.queryByText(/起个名字/)).not.toBeInTheDocument();
  });

  it('从 Finder 拖文件夹进来 = 添加工作区（webview 拖拽事件给真实路径）', async () => {
    render(<Harness />);
    await screen.findByText('game-b');
    const hitTest = vi.fn((): HTMLElement => screen.getByTestId<HTMLElement>('workspace-list'));
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: hitTest });

    act(() => {
      drop.handler?.({ payload: { type: 'enter', paths: [], position: { x: 10, y: 10 } } });
    });
    expect(screen.getByTestId('workspace-drop-hint')).toBeInTheDocument();

    // 逐个登记是异步的：act 结束前把微任务冲干净（否则第二台还没发出去）
    await act(async () => {
      drop.handler?.({ payload: { type: 'drop', paths: [WS_B, '/Users/me/game-c'], position: { x: 10, y: 10 } } });
      await Promise.resolve();
    });

    // 一次拖进来的每个文件夹都登记一遍（异步逐个加，等一拍）
    await waitFor(() => expect(workspaceAdd).toHaveBeenCalledWith('/Users/me/game-c', undefined, true));
    expect(workspaceAdd).toHaveBeenCalledWith(WS_B, undefined, true);
    expect(screen.queryByTestId('workspace-drop-hint')).not.toBeInTheDocument();
  });

  it('相对路径在第一步就被拦下（前端先给反馈，不等到引擎报错）', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByTestId('workspace-add'));
    await user.type(await screen.findByPlaceholderText('/Users/me/Documents/game-a'), './rel');

    expect(screen.getByText('要绝对路径（或 ~ 开头）')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '添加这个工作区' })).toBeDisabled();
    expect(workspaceAdd).not.toHaveBeenCalled();
  });

  it('⌘O 也能添加工作区：区域常驻，按下去就出现手输框（原生不可用时的兜底）', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    expect(screen.getByTestId('workspace-region')).toBeInTheDocument();
    // 一开始没有添加表单
    expect(screen.queryByPlaceholderText('/Users/me/Documents/game-a')).not.toBeInTheDocument();

    await user.keyboard('{Meta>}o{/Meta}');

    expect(await screen.findByPlaceholderText('/Users/me/Documents/game-a')).toBeInTheDocument();
    expect(workspaceAdd).not.toHaveBeenCalled();
  });

  it('点工作区名字 = 切过去（幂等 workspace.add）；「打开」这个按钮已经不存在', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await screen.findByText('game-b');
    expect(screen.queryByText('打开')).not.toBeInTheDocument();

    const rows = screen.getAllByTestId('workspace-row');
    const second = rows[1];
    expect(second).toBeDefined();
    await user.click(within(second as HTMLElement).getByTestId('workspace-switch'));

    expect(workspaceAdd).toHaveBeenCalledWith(WS_B, 'game-b', true);
    expect(screen.getByTestId('workspace-region')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('行尾的 ＋ = 先弹输入框起名，提交才 workflow.create（在**那个**工作区里）', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await screen.findByText('game-b');
    const rows = screen.getAllByTestId('workspace-row');
    const second = rows[1];
    expect(second).toBeDefined();
    await user.click(within(second as HTMLElement).getByTestId('workspace-new-session'));

    // 不是当前工作区：先切过去（幂等）
    await waitFor(() => expect(workspaceAdd).toHaveBeenCalledWith(WS_B, 'game-b', true));

    // 但**还没建**：起名表单出来了，输名字之前一个都不建
    expect(workflowCreate).not.toHaveBeenCalled();
    const input = await screen.findByPlaceholderText('例如 斗技');
    await user.type(input, '新工作流甲');
    await user.click(screen.getByRole('button', { name: '创建' }));

    await waitFor(() => expect(workflowCreate).toHaveBeenCalledWith('新工作流甲', 'flow'));
  });

  it('新建工作流可以选类型：默认「状态机」，选「行为树」后 workflow.create 带 type: policy', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await screen.findByText('斗技');
    const rows = screen.getAllByTestId('workspace-row');
    const first = rows[0];
    expect(first).toBeDefined();
    await user.click(within(first as HTMLElement).getByTestId('workspace-new-session'));

    // 三选一：状态机 / 行为树 / AI，默认选中状态机（不加任何说明段落）
    const group = await screen.findByRole('radiogroup', { name: '类型' });
    expect(within(group).getByTestId('workflow-type-flow')).toHaveAttribute('aria-checked', 'true');
    expect(within(group).getByTestId('workflow-type-policy')).toHaveAttribute('aria-checked', 'false');
    expect(
      within(group)
        .getAllByRole('radio')
        .map((radio) => radio.textContent),
    ).toEqual(['状态机', '行为树', 'AI']);
    // 三个选项各带自己的图标（与标签/列表保持一致的类型图标）
    expect(
      within(group)
        .getAllByRole('radio')
        .map((radio) => radio.querySelector('[data-testid="workflow-type-icon"]')?.getAttribute('data-type')),
    ).toEqual(['flow', 'policy', 'jev']);

    await user.click(within(group).getByTestId('workflow-type-policy'));
    expect(within(group).getByTestId('workflow-type-policy')).toHaveAttribute('aria-checked', 'true');
    expect(within(group).getByTestId('workflow-type-flow')).toHaveAttribute('aria-checked', 'false');

    await user.type(await screen.findByPlaceholderText('例如 斗技'), '行为树甲');
    await user.click(screen.getByRole('button', { name: '创建' }));

    await waitFor(() => expect(workflowCreate).toHaveBeenCalledWith('行为树甲', 'policy'));
  });

  it('当前工作区行尾的 ＋：不重复切工作区，同样先起名再建；取消则什么都不建', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await screen.findByText('斗技');
    const rows = screen.getAllByTestId('workspace-row');
    const first = rows[0];
    expect(first).toBeDefined();
    await user.click(within(first as HTMLElement).getByTestId('workspace-new-session'));

    expect(workspaceAdd).not.toHaveBeenCalled();
    await screen.findByPlaceholderText('例如 斗技');
    await user.click(screen.getByRole('button', { name: '取消' }));

    expect(workflowCreate).not.toHaveBeenCalled();
    expect(screen.queryByPlaceholderText('例如 斗技')).not.toBeInTheDocument();
  });

  it('折叠：点**当前**工作区的名字收起它的工作流，再点展开（点别的工作区名字 = 切过去）', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await screen.findByText('斗技');
    const disclosure = screen.getAllByTestId('workspace-disclosure')[0];
    expect(disclosure).toHaveAttribute('aria-expanded', 'true');

    // 点当前工作区的名字 = 折叠（不是切换：不发 workspace.add）
    await user.click(await screen.findByText('我的工作区'));
    expect(workspaceAdd).not.toHaveBeenCalled();

    expect(screen.getAllByTestId('workspace-disclosure')[0]).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryAllByTestId('workspace-workflow-row')).toHaveLength(0);

    // noUncheckedIndexedAccess：`[0]` 是 `HTMLElement | undefined`，取出来先兜一下类型
    const toggler = screen.getAllByTestId('workspace-disclosure')[0];
    expect(toggler).toBeDefined();
    await user.click(toggler as HTMLElement);
    expect(screen.getAllByTestId('workspace-workflow-row')).toHaveLength(WORKFLOWS.length);
  });

  it('每个工作区各自展开/收起：展开一个不会把另一个收起来', async () => {
    const user = userEvent.setup();
    replies.trees[WS_B] = [
      {
        name: 'b-斗技',
        root: `${WS_B}/b-斗技`,
        nodes: 1,
        edges: 0,
        recognizers: 0,
        templates: 0,
        modified: 0,
      },
    ];
    useLibraryStore.setState({ workflowLists: { [WS_A]: WORKFLOWS, [WS_B]: replies.trees[WS_B] } });
    render(<Harness />);

    expect(await screen.findByText('斗技')).toBeInTheDocument();
    const rows = screen.getAllByTestId('workspace-row');
    const second = rows[1];
    expect(second).toBeDefined();
    const disclosure = within(second as HTMLElement).getByTestId('workspace-disclosure');
    expect(disclosure).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('b-斗技')).toBeInTheDocument();

    await user.click(disclosure);
    expect(disclosure).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('b-斗技')).not.toBeInTheDocument();
    expect(screen.getByText('斗技')).toBeInTheDocument();

    await user.click(disclosure);
    expect(screen.getByText('b-斗技')).toBeInTheDocument();
    expect(screen.getByText('斗技')).toBeInTheDocument();
    expect(workspaceAdd).not.toHaveBeenCalled();
  });

  it('搜索：按名字过滤工作区与工作流（本地过滤）', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByTitle('搜索工作区与工作流（⌘F）'));
    await user.type(screen.getByPlaceholderText('搜索工作区 / 工作流'), 'game-b');

    expect(screen.getByText('game-b')).toBeInTheDocument();
    expect(screen.queryByText('我的工作区')).not.toBeInTheDocument();
    expect(screen.queryByText('斗技')).not.toBeInTheDocument();

    await user.clear(screen.getByPlaceholderText('搜索工作区 / 工作流'));
    await user.type(screen.getByPlaceholderText('搜索工作区 / 工作流'), '斗');
    expect(screen.getByText('斗技')).toBeInTheDocument();
  });

  it('移除工作区之一：工作区目录行上「只从列表移除（不动文件）」—— 行内二次确认，deleteFiles:false', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    const [firstRow] = await screen.findAllByTestId('workspace-row');
    await user.click(within(firstRow as HTMLElement).getByTestId('workspace-row-unlist'));

    expect(screen.getByText(/磁盘上的文件一个都不会动/)).toBeInTheDocument();
    expect(workspaceRemove).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: '确认移除' }));
    expect(workspaceRemove).toHaveBeenCalledWith(WS_A, false);
  });

  it('移除工作区之二：工作区目录行上「真删除（不可恢复）」—— 确认文案写明不可恢复，且不弹原生 prompt', async () => {
    const prompt = vi.fn();
    vi.stubGlobal('prompt', prompt);
    const user = userEvent.setup();
    const { container } = render(<Harness />);

    const [firstRow] = await screen.findAllByTestId('workspace-row');
    await user.click(within(firstRow as HTMLElement).getByTestId('workspace-row-delete'));

    expect(screen.getByText('删除后不可恢复。')).toBeInTheDocument();
    expect(container.textContent ?? '').not.toContain('回收站');
    expect(workspaceRemove).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: '确认删除' }));
    expect(workspaceRemove).toHaveBeenCalledWith(WS_A, true);
    expect(prompt).not.toHaveBeenCalled();
  });

  it('目录被删掉的工作区（exists:false）：灰掉 + 「目录不存在」+ 只能从列表移除', async () => {
    replies.list = {
      active: WS_A,
      recommended: RECOMMENDED,
      items: [...WORKSPACES, { name: 'gone', root: WS_GONE, active: false, exists: false }],
    };
    useLibraryStore.setState({
      workspaces: [...WORKSPACES, { name: 'gone', root: WS_GONE, active: false, exists: false }],
    });
    const user = userEvent.setup();
    render(<Harness />);

    expect(await screen.findByText('目录不存在')).toBeInTheDocument();
    await user.click(screen.getByText('从列表移除'));
    await user.click(screen.getByRole('button', { name: '确认移除' }));

    expect(workspaceRemove).toHaveBeenCalledWith(WS_GONE, false);
  });

  it('一个工作区都没有（active null）：列表为空 + 主按钮「添加工作区…」+ 次按钮「默认工作区」', async () => {
    replies.list = { active: null, recommended: RECOMMENDED, items: [] };
    useLibraryStore.setState({ workspaceRoot: '', workspaces: [], workflows: [] });
    render(<Harness />);

    expect(await screen.findByText('还没有工作区')).toBeInTheDocument();
    expect(screen.getByTestId('workspace-add')).toBeInTheDocument();
    // 「用默认工作区」那条次入口也取消了（推荐目录不再是界面上的一个动作）
    expect(screen.queryByText('默认工作区')).not.toBeInTheDocument();
  });

  it('手输兜底表单开着时：不再叠一个「添加工作区…」，取消是按钮且关得掉', async () => {
    replies.list = { active: null, recommended: RECOMMENDED, items: [] };
    useLibraryStore.setState({ workspaceRoot: '', workspaces: [], workflows: [] });
    const user = userEvent.setup();
    render(<Harness />);

    expect(await screen.findByRole('button', { name: '添加工作区…' })).toBeInTheDocument();
    await user.click(screen.getByTestId('workspace-add'));

    // 手输框（原生对话框在 vitest 里必然拿不到 → 走兜底）
    expect(await screen.findByPlaceholderText('/Users/me/Documents/game-a')).toBeInTheDocument();
    // 表单里的两个动作都在这：主按钮 + 取消（取消以前是行末一个裸文字，会被挤成竖排）
    expect(screen.getByRole('button', { name: '添加这个工作区' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '取消' })).toBeInTheDocument();
    // 表单开着的时候，空态那个蓝色「添加工作区…」不再重复出现
    expect(screen.queryByRole('button', { name: '添加工作区…' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '取消' }));
    expect(screen.queryByPlaceholderText('/Users/me/Documents/game-a')).not.toBeInTheDocument();
    // 关掉之后空态按钮回来（重新查一次：React 会换掉那个节点）
    expect(screen.getByRole('button', { name: '添加工作区…' })).toBeInTheDocument();
  });

  it('还在跑的工作流行：运行点 + 设备名，切走之后也看得见', async () => {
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
      activeId: 'other',
    });
    useSessionStore.setState({
      currentWorkflow: { root: `${WS_A}/御魂` } as never,
      running: { 'dev-1': true },
      runningWorkflowRoots: { 'dev-1': [`${WS_A}/斗技`] },
    });
    render(<Harness />);

    const [liveRow] = await screen.findAllByTestId('workspace-workflow-row');
    expect(within(liveRow as HTMLElement).getByText('斗技')).toBeInTheDocument();
    expect(within(liveRow as HTMLElement).getByTestId('workflow-run-toggle')).toHaveTextContent('MuMu');
    expect(within(liveRow as HTMLElement).queryByText('运行中')).not.toBeInTheDocument();
    expect(within(liveRow as HTMLElement).getByTestId('run-live-dot')).toBeInTheDocument();
    expect(within(liveRow as HTMLElement).queryByTestId('run-busy-spinner')).not.toBeInTheDocument();
    // 运行中：行首让位给运行点（类型 logo 收起，右栏不像文件列表那样再挤一个图标）
    expect(within(liveRow as HTMLElement).queryByTestId('workflow-type')).not.toBeInTheDocument();
  });

  it('展开运行中的工作流：点设备名跳转且列表不收起，也可以直接停', async () => {
    const user = userEvent.setup();
    const stopRun = vi.fn(() => Promise.resolve());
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
      activeId: 'other',
    });
    useSessionStore.setState({
      currentWorkflow: { root: `${WS_A}/御魂` } as never,
      running: { 'dev-1': true },
      runningWorkflowRoots: { 'dev-1': [`${WS_A}/斗技`] },
      stopRun,
    });
    render(<Harness />);

    await user.click(await screen.findByTestId('workflow-run-toggle'));
    expect(screen.getByTestId('workflow-run-targets')).toBeInTheDocument();

    await user.click(within(screen.getByTestId('run-target-dev-1')).getByText('MuMu'));
    expect(useDeviceStore.getState().activeId).toBe('dev-1');
    expect(switchWorkflow).toHaveBeenCalledWith(`${WS_A}/斗技`);
    expect(screen.getByTestId('workflow-run-targets')).toBeInTheDocument();

    await user.click(screen.getByTestId('run-target-stop-dev-1'));
    expect(stopRun).toHaveBeenCalledWith('dev-1', `${WS_A}/斗技`);
  });

  it('点工作流名字 = 切过去（走 switchWorkflow）', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(await screen.findByText('御魂'));

    expect(switchWorkflow).toHaveBeenCalledWith(`${WS_A}/御魂`);
  });

  it('工作流行悬停「重命名」：内联表单预填当前名字，提交才 renameWorkflow', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const [row] = await screen.findAllByTestId('workspace-workflow-row');

    await user.click(within(row as HTMLElement).getByTitle('重命名'));

    // 内联表单（不是 prompt）：预填当前名字
    const input = await screen.findByDisplayValue('斗技');
    expect(screen.getByText('重命名「斗技」')).toBeInTheDocument();
    expect(workflowRename).not.toHaveBeenCalled();

    await user.clear(input);
    await user.type(input, '斗技2');
    const form = screen.getByText('重命名「斗技」').closest('form');
    await user.click(within(form as HTMLElement).getByRole('button', { name: '重命名' }));

    expect(workflowRename).toHaveBeenCalledWith(`${WS_A}/斗技`, '斗技2');
  });

  it('工作流行悬停「复制一份」：直接复制成「-副本」', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const [row] = await screen.findAllByTestId('workspace-workflow-row');

    await user.click(within(row as HTMLElement).getByTitle('复制一份'));

    expect(workflowDuplicate).toHaveBeenCalledWith(`${WS_A}/斗技`, '斗技-副本');
  });

  it('工作流行悬停「删除」：行内二次确认，取消不删、确认才删', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const [row] = await screen.findAllByTestId('workspace-workflow-row');

    await user.click(within(row as HTMLElement).getByTitle(/删除（真删除，不可恢复）/));
    expect(await screen.findByText(/删除「斗技」？/)).toBeInTheDocument();
    expect(workflowDelete).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: '取消' }));
    expect(screen.queryByText(/删除「斗技」？/)).not.toBeInTheDocument();
    expect(workflowDelete).not.toHaveBeenCalled();

    const [again] = await screen.findAllByTestId('workspace-workflow-row');
    await user.click(within(again as HTMLElement).getByTitle(/删除（真删除，不可恢复）/));
    await user.click(await screen.findByRole('button', { name: '确认删除' }));
    expect(workflowDelete).toHaveBeenCalledWith(`${WS_A}/斗技`);
  });

  it('有工作区但没有工作流：工作区行照常在，只是没有工作流行（不炸、不重复列表）', async () => {
    replies.trees = { [WS_A]: [], [WS_B]: [] };
    useLibraryStore.setState({
      workspaceRoot: WS_A,
      workflows: [],
      workflowLists: { [WS_A]: [], [WS_B]: [] },
    });
    render(<Harness />);

    expect(await screen.findByText('我的工作区')).toBeInTheDocument();
    expect(screen.queryAllByTestId('workspace-workflow-row')).toHaveLength(0);
    expect(screen.queryByText('斗技')).not.toBeInTheDocument();
  });

  it('Esc 收起行内表单（区域不消失）；区域挂载即拉一次工作区列表（不做本地缓存）', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    expect(workspaceList).toHaveBeenCalledTimes(1);
    expect(within(screen.getByTestId('workspace-list')).getByText('我的工作区')).toBeInTheDocument();

    await user.click(screen.getByTestId('workspace-add'));
    expect(await screen.findByPlaceholderText('/Users/me/Documents/game-a')).toBeInTheDocument();

    await user.keyboard('{Escape}');
    expect(screen.queryByPlaceholderText('/Users/me/Documents/game-a')).not.toBeInTheDocument();
    // 区域本身常驻
    expect(screen.getByTestId('workspace-region')).toBeInTheDocument();
  });

  it('读不回来的工作流在列表里标出来，而不是静默当空图', () => {
    const broken = [
      {
        name: '坏图',
        root: `${WS_A}/坏图`,
        nodes: 0,
        edges: 0,
        recognizers: 0,
        templates: 0,
        modified: 0,
        error: '边 e1 的 from 节点不存在: n_gone',
      },
    ];
    useLibraryStore.setState({
      workspaceRoot: WS_A,
      workflows: broken,
      workflowLists: { [WS_A]: broken, [WS_B]: [] },
    });
    render(<Harness />);

    const badge = screen.getByTestId('workflow-error');
    expect(badge).toHaveTextContent('读不了');
    expect(badge).toHaveAttribute('title', expect.stringContaining('from 节点不存在'));
  });

  it('导出工作流：选 .zip 路径后让引擎打包整个目录，toast 报完整路径并可打开所在文件夹', async () => {
    const user = userEvent.setup();
    archive.pickSavePath.mockResolvedValue({ kind: 'picked', path: 'S:\\game\\导出\\斗技.zip' });
    archive.workflowExport.mockResolvedValue({
      target: 'S:\\game\\导出\\斗技.zip',
      files: 12,
      bytes: 4096,
    });
    render(<Harness />);
    const [row] = await screen.findAllByTestId('workspace-workflow-row');

    await user.click(within(row as HTMLElement).getByTitle('导出工作流压缩包（含模板）'));

    await waitFor(() => expect(archive.workflowExport).toHaveBeenCalledTimes(1));
    expect(archive.pickSavePath).toHaveBeenCalledWith(
      expect.objectContaining({ suggestedName: '斗技.zip', extensions: ['zip'] }),
    );
    // 导出的是这个工作流的**目录**（模板、清单都在里面），不是内存里的 graph JSON
    expect(archive.workflowExport).toHaveBeenCalledWith(`${WS_A}/斗技`, 'S:\\game\\导出\\斗技.zip');

    // 反馈走右下角 toast，不再在面板里印一行字
    expect(screen.queryByText(/已导出/)).not.toBeInTheDocument();
    const [toast] = useToastStore.getState().toasts;
    expect(toast?.tone).toBe('success');
    expect(toast?.message).toBe('已导出到 S:\\game\\导出\\斗技.zip');

    toast?.actions?.[0]?.onClick();
    expect(archive.revealPath).toHaveBeenCalledWith('S:\\game\\导出\\斗技.zip');
  });

  it('导入工作流：选 .zip 后引擎解压成新工作流、刷新并切过去，toast 报名字', async () => {
    const user = userEvent.setup();
    archive.pickFileResult.mockResolvedValue({ kind: 'picked', path: 'S:\\下载\\斗技.zip' });
    archive.workflowImport.mockResolvedValue({
      created: `${WS_A}/斗技-导入`,
      current: `${WS_A}/斗技-导入`,
      items: WORKFLOWS,
    });
    render(<Harness />);
    const [row] = await screen.findAllByTestId('workspace-workflow-row');

    await user.click(within(row as HTMLElement).getByTitle('导入工作流压缩包（.zip）'));

    await waitFor(() => expect(archive.workflowImport).toHaveBeenCalledWith('S:\\下载\\斗技.zip'));
    await waitFor(() => expect(switchWorkflow).toHaveBeenCalledWith(`${WS_A}/斗技-导入`));

    const [toast] = useToastStore.getState().toasts;
    expect(toast?.tone).toBe('success');
    expect(toast?.message).toBe('已导入「斗技-导入」');
  });
});
