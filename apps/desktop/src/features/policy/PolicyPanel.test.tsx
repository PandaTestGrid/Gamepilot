import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/components/recognizers/RecognizerPicker', () => ({
  RecognizerPicker: ({
    value,
    labels,
    onChange,
  }: {
    value: string;
    labels?: readonly string[];
    onChange: (label: string) => void;
  }) => (
    <select aria-label="识别器" value={value} onChange={(event) => onChange(event.target.value)}>
      <option value="">未选择</option>
      {(labels ?? []).map((label) => (
        <option key={label} value={label}>
          {label}
        </option>
      ))}
      {value && !(labels ?? []).includes(value) ? <option value={value}>{value}</option> : null}
    </select>
  ),
}));

vi.mock('@/lib/policy/policy-rpc', () => ({
  policyGet: vi.fn(),
  policySave: vi.fn(),
  policyValidate: vi.fn(),
  policyRunStatus: vi.fn().mockResolvedValue({ running: false, workflowRoot: '', runId: '', status: 'idle' }),
  policyRunStart: vi.fn(),
  policyRunStop: vi.fn(),
}));

import { PolicyPanel } from '@/features/policy/PolicyPanel';
import { WorkflowRunControl } from '@/layout/run/WorkflowRunControl';
import { policyGet, policySave } from '@/lib/policy/policy-rpc';
import { useDeviceStore } from '@/stores/device.store';
import { useEventStore } from '@/stores/event.store';
import { useToastStore } from '@/stores/toast.store';
import { useUiStore } from '@/stores/ui.store';

const getMock = vi.mocked(policyGet);
const saveMock = vi.mocked(policySave);

/** 面板错误统一走右下角 toast：断言 toast 文案（不再有面板内错误条）。 */
function toastText(): string {
  return useToastStore.getState().toasts.map((item) => item.message).join('\n');
}

const SAVED = {
  version: 1,
  name: '战斗策略',
  root: {
    id: 'p_root',
    type: 'root',
    label: '根',
    children: [
      {
        id: 'p_root_fallback',
        type: 'selector',
        label: '主循环',
        children: [{ id: 'p_hit', type: 'skill', params: { action: { type: 'tap', x: 0.5, y: 0.5 } } }],
      },
    ],
  },
};

function makeDataTransfer(): DataTransfer {
  const store = new Map<string, string>();
  return {
    effectAllowed: 'copy',
    dropEffect: 'copy',
    types: [] as string[],
    setData: (key: string, value: string) => {
      store.set(key, value);
    },
    getData: (key: string) => store.get(key) ?? '',
  } as unknown as DataTransfer;
}

beforeEach(() => {
  vi.clearAllMocks();
  useDeviceStore.setState({ activeId: undefined });
  useEventStore.setState({ events: {}, filter: 'all', seq: 0 });
  useToastStore.setState({ toasts: [] });
  window.localStorage.clear();
  getMock.mockResolvedValue({ exists: true, path: '/wf/policy.json', policy: SAVED });
  saveMock.mockImplementation((policy) => Promise.resolve({ ok: true, path: '/wf/policy.json', policy }));
});

describe('策略树面板', () => {
  it('读取 policy.json，默认选中根；改名自动落盘（没有手动保存按钮/未保存行）', async () => {
    render(
      <>
        <PolicyPanel />
        <WorkflowRunControl kind="policy" />
      </>,
    );

    expect(await screen.findByTestId('policy-node-p_root')).toBeInTheDocument();
    expect(screen.getByLabelText('名称')).toHaveValue('主循环');
    expect(screen.getByLabelText('类型')).toHaveValue('selector');
    expect(screen.queryByRole('button', { name: '保存' })).toBeNull();
    expect(screen.queryByTestId('policy-panel-status')).toBeNull();
    expect(screen.getByRole('button', { name: '运行策略' })).toBeDisabled();

    const name = screen.getByLabelText('名称');
    await userEvent.clear(name);
    await userEvent.type(name, '战斗');
    expect(name).toHaveValue('战斗');

    await waitFor(() =>
      expect(
        saveMock.mock.calls.some(
          (call) =>
            (call[0] as { root?: { children?: Array<{ label?: string }> } }).root?.children?.[0]?.label ===
            '战斗',
        ),
      ).toBe(true),
    );
  });

  it('键盘 Enter 选中子节点，右栏切换到它的类型与动作字段', async () => {
    render(<PolicyPanel />);

    const child = await screen.findByTestId('policy-node-p_hit');
    fireEvent.keyDown(child, { key: 'Enter' });

    await waitFor(() => expect(screen.getByLabelText('类型')).toHaveValue('skill'));
    const inspector = within(screen.getByTestId('policy-inspector'));
    expect(inspector.getByTestId('policy-action-fields')).toBeInTheDocument();
    expect(inspector.getByTestId('policy-action-type')).toHaveValue('tap');
  });

  it('从左栏加节点后自动保存：payload 是引擎的嵌套文档，新节点挂在当前选中的根下', async () => {
    render(<PolicyPanel />);
    await screen.findByTestId('policy-node-p_root');

    await userEvent.click(screen.getByRole('button', { name: '添加动作' }));
    await waitFor(() => expect(document.querySelectorAll('[data-policy-node-id]')).toHaveLength(4));

    await waitFor(() => expect(saveMock).toHaveBeenCalled());
    const payload = saveMock.mock.calls.at(-1)?.[0] as {
      version: number;
      root: {
        id: string;
        type: string;
        children: Array<{ id: string; type: string; children: Array<{ id: string; type: string }> }>;
      };
    };
    expect(payload.version).toBe(1);
    expect(payload.root.id).toBe('p_root');
    expect(payload.root.type).toBe('root');
    expect(payload.root.children.map((item) => item.type)).toEqual(['selector']);
    expect(payload.root.children[0]?.children.map((item) => item.type)).toEqual(['skill', 'skill']);
  });

  it('选中的是叶子时左栏置灰并给出原因，不再点了才发现不能加', async () => {
    render(<PolicyPanel />);
    const child = await screen.findByTestId('policy-node-p_hit');
    fireEvent.keyDown(child, { key: 'Enter' });

    expect(await screen.findByTestId('policy-palette-hint')).toHaveTextContent('不能再加子节点');
    const addButton = screen.getByRole('button', { name: '添加识别条件' });
    // 仍然是"点了也不会加"：用 aria-disabled 标记而不是原生 disabled（保留从目录拖到别的节点的能力）
    expect(addButton).toHaveAttribute('aria-disabled', 'true');
    const nodeCount = document.querySelectorAll('[data-policy-node-id]').length;
    fireEvent.click(addButton);
    expect(document.querySelectorAll('[data-policy-node-id]')).toHaveLength(nodeCount);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('半成品树（组合节点还没子节点）也实时保存，不报引擎校验错误', async () => {
    getMock.mockResolvedValueOnce({ exists: false, path: '', policy: null });
    render(<PolicyPanel />);
    expect(await screen.findByTestId('policy-quickstart')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: '添加选择' }));
    await waitFor(() => expect(saveMock).toHaveBeenCalled(), { timeout: 3000 });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('半成品树（守卫还差子节点）也写盘，不弹引擎路径式校验错误', async () => {
    render(<PolicyPanel />);
    await screen.findByTestId('policy-node-p_hit');
    await userEvent.click(screen.getByRole('button', { name: '添加守卫' }));

    expect(await screen.findByTestId('policy-node-issues')).toHaveTextContent('至少需要 2 个子节点');
    await waitFor(() => expect(saveMock).toHaveBeenCalled(), { timeout: 3000 });
    expect(toastText()).not.toContain('root.children');
  });

  it('空策略可以从模板开始，直接生成并自动保存的树', async () => {
    getMock.mockResolvedValueOnce({ exists: false, path: '', policy: null });
    render(<PolicyPanel />);

    expect(await screen.findByTestId('policy-quickstart')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '识别后处理' }));

    expect(await screen.findByTestId('policy-node-p_combat_root')).toBeInTheDocument();
    expect(screen.getByDisplayValue('优先处理危险')).toBeInTheDocument();
    await waitFor(() => expect(saveMock).toHaveBeenCalled());
  });

  it('空策略默认就有根节点（像流程的启动器），根不能删，可直接往根上挂节点', async () => {
    getMock.mockResolvedValueOnce({ exists: false, path: '', policy: null });
    render(<PolicyPanel />);

    const root = await screen.findByTestId('policy-node-p_root');
    expect(within(root).getAllByText('根').length).toBeGreaterThan(0);
    // 默认选中的是 Root 下的顶层选择器；先选中 Root 再看删除按钮（根节点置灰）
    fireEvent.keyDown(root, { key: 'Enter' });
    expect(await screen.findByRole('button', { name: /删除节点/ })).toBeDisabled();

    // 键盘 Delete 不删根，并给出原因
    fireEvent.keyDown(root, { key: 'Delete' });
    expect(screen.getByTestId('policy-node-p_root')).toBeInTheDocument();
    await waitFor(() => expect(toastText()).toContain('根节点不能删除'));

    // 右键菜单里的删除同样置灰
    fireEvent.contextMenu(root);
    await screen.findByTestId('policy-context-menu');
    expect(screen.getByTestId('policy-menu-delete')).toBeDisabled();
    fireEvent.keyDown(document.body, { key: 'Escape' });

    // 左栏加一个动作叶子：挂在 Root 下的顶层选择器（Root 本身只允许 1 个子节点）
    fireEvent.keyDown(await screen.findByTestId('policy-node-p_root_fallback'), { key: 'Enter' });
    await userEvent.click(screen.getByRole('button', { name: '添加动作' }));
    expect(await screen.findByTestId('policy-node-p_root')).toBeInTheDocument();
    expect(screen.queryByTestId('policy-quickstart')).toBeNull();
    await waitFor(() => expect(saveMock).toHaveBeenCalled());
  });

  it('读取失败时显示引擎错误，不伪造本地成功', async () => {
    getMock.mockRejectedValueOnce(new Error('policy.json 校验失败（坏了）'));
    render(<PolicyPanel />);

    await waitFor(() => expect(toastText()).toContain('policy.json 校验失败'));
  });

  it('策略节点里录到的识别器会回填到动作目标并自动保存', async () => {
    render(<PolicyPanel />);
    await screen.findByTestId('policy-node-p_hit');

    act(() => {
      useUiStore.setState({ policyRecResult: { nodeId: 'p_hit', slot: 0, label: '按钮' } });
    });

    await waitFor(() => expect(saveMock).toHaveBeenCalled());
    const payload = saveMock.mock.calls.at(-1)?.[0] as {
      root: { children: Array<{ children: Array<{ params: { action: Record<string, unknown> } }> }> };
    };
    const action = payload.root.children[0]?.children[0]?.params.action as Record<string, unknown>;
    expect(action).toMatchObject({ target: '按钮' });
    expect(action).not.toHaveProperty('x');
    expect(useUiStore.getState().policyRecResult).toBeNull();
  });

  it('切走（卸载）时把还没到 300ms 的草稿落盘', async () => {
    const { unmount } = render(<PolicyPanel />);
    await screen.findByTestId('policy-node-p_root');

    fireEvent.change(screen.getByLabelText('名称'), { target: { value: '切换前改动' } });
    unmount();

    await waitFor(() => {
      expect(
        saveMock.mock.calls.some(
          (call) =>
            (call[0] as { root?: { children?: Array<{ label?: string }> } }).root?.children?.[0]?.label ===
            '切换前改动',
        ),
      ).toBe(true);
    });
  });

  it('改优先级后同级按优先级重排并保存', async () => {
    getMock.mockResolvedValue({
      exists: true,
      path: '/wf/policy.json',
      policy: {
        version: 1,
        name: '',
        root: {
          id: 'p_root',
          type: 'selector',
          label: '根节点',
          children: [
            { id: 'p_a', type: 'skill', label: 'A', params: { action: { type: 'tap', x: 0.5, y: 0.5 } } },
            { id: 'p_b', type: 'skill', label: 'B', params: { action: { type: 'tap', x: 0.5, y: 0.5 } } },
          ],
        },
      },
    });
    render(<PolicyPanel />);
    const b = await screen.findByTestId('policy-node-p_b');
    fireEvent.keyDown(b, { key: 'Enter' });

    const priority = await screen.findByLabelText('优先级');
    fireEvent.change(priority, { target: { value: '9' } });
    await waitFor(() => expect(saveMock).toHaveBeenCalled());
    const payload = saveMock.mock.calls.at(-1)?.[0] as {
      root: { children: Array<{ id: string; children: Array<{ id: string; priority?: number }> }> };
    };
    const top = payload.root.children[0]?.children ?? [];
    expect(top.map((child) => child.id)).toEqual(['p_b', 'p_a']);
    expect(top[0]?.priority).toBe(9);
  });

  it('画布节点卡内直接改参数会写回并保存（不只在详情面板）', async () => {
    render(<PolicyPanel />);
    const card = await screen.findByTestId('policy-node-p_hit');
    const expand = card.querySelector('button[aria-label*="展开"]');
    expect(expand).not.toBeNull();
    fireEvent.click(expand!);

    const type = await within(card).findByTestId('policy-action-type');
    fireEvent.change(type, { target: { value: 'key' } });

    await waitFor(() => expect(saveMock).toHaveBeenCalled());
    const payload = saveMock.mock.calls.at(-1)?.[0] as {
      root: { children: Array<{ children: Array<{ params: { action: { type: string } } }> }> };
    };
    expect(payload.root.children[0]?.children[0]?.params.action.type).toBe('key');
  });

  it('左栏控制节点可直接拖到画布节点上作为子节点（不用先选中）', async () => {
    render(<PolicyPanel />);
    await screen.findByTestId('policy-node-p_hit');

    const dataTransfer = makeDataTransfer();
    fireEvent.dragStart(screen.getByRole('button', { name: '添加顺序' }), { dataTransfer });
    const target = screen.getByTestId('policy-node-p_root_fallback');
    fireEvent.dragOver(target, { dataTransfer });
    fireEvent.drop(target, { dataTransfer });

    await waitFor(() => expect(saveMock).toHaveBeenCalled());
    const payload = saveMock.mock.calls.at(-1)?.[0] as {
      root: { children: Array<{ children: Array<{ type: string }> }> };
    };
    expect(payload.root.children[0]?.children.map((child) => child.type)).toEqual(['skill', 'sequence']);
  });

  it('拖到叶子节点上不会加子节点，并提示原因', async () => {
    render(<PolicyPanel />);
    const leaf = await screen.findByTestId('policy-node-p_hit');
    const nodeCount = document.querySelectorAll('[data-policy-node-id]').length;

    const dataTransfer = makeDataTransfer();
    fireEvent.dragStart(screen.getByRole('button', { name: '添加动作' }), { dataTransfer });
    fireEvent.dragOver(leaf, { dataTransfer });
    fireEvent.drop(leaf, { dataTransfer });

    await waitFor(() => expect(toastText()).toContain('不能再加子节点'));
    expect(document.querySelectorAll('[data-policy-node-id]')).toHaveLength(nodeCount);
  });
});
