import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
import { policyGet, policySave } from '@/lib/policy/policy-rpc';
import { useDeviceStore } from '@/stores/device.store';
import { useEventStore } from '@/stores/event.store';
import { useSessionStore } from '@/stores/session.store';

const getMock = vi.mocked(policyGet);
const saveMock = vi.mocked(policySave);

const TREE = {
  version: 1,
  root: {
    id: 'p_root',
    type: 'selector',
    label: '主循环',
    children: [
      {
        id: 'p_branch',
        type: 'sequence',
        label: '分支',
        children: [
          { id: 'p_hit', type: 'skill', label: '攻击', params: { action: { type: 'click', x: 0.5, y: 0.5 } } },
        ],
      },
      {
        id: 'p_wait',
        type: 'compare',
        label: '等待',
        params: { items: [{ key: 'detections.金币' }], mode: 'all' },
      },
    ],
  },
};

function nodeCount(): number {
  return document.querySelectorAll('[data-policy-node-id]').length;
}

function menuItem(key: string): HTMLElement {
  return screen.getByTestId(`policy-menu-${key}`);
}

beforeEach(() => {
  vi.clearAllMocks();
  useDeviceStore.setState({ activeId: undefined });
  useEventStore.setState({ events: {}, filter: 'all', seq: 0 });
  useSessionStore.setState({ currentWorkflow: { root: '/wf', name: '测试' } as never });
  window.localStorage.clear();
  getMock.mockResolvedValue({ exists: true, path: '/wf/policy.json', policy: TREE });
  saveMock.mockImplementation((policy) => Promise.resolve({ ok: true, path: '/wf/policy.json', policy }));
});

describe('策略节点交互（右键菜单/复制粘贴/快捷键/折叠）', () => {
  it('右键节点：添加子节点按分组展开，点类型后挂到该节点下', async () => {
    render(<PolicyPanel />);
    // 空策略也有默认根节点：先等引擎的树加载完，别把默认根当成已加载
    await screen.findByTestId('policy-node-p_hit');
    const target = screen.getByTestId('policy-node-p_root_fallback');
    // 卡片参数摘要（识别条件/动作等）直接显示在节点上
    expect(screen.getByTestId('policy-node-summary-p_hit')).toHaveTextContent('点击 (0.5, 0.5)');
    expect(screen.getByTestId('policy-node-summary-p_wait')).toHaveTextContent('识别到 金币');
    fireEvent.contextMenu(target);

    expect(await screen.findByTestId('policy-context-menu')).toBeInTheDocument();
    await userEvent.click(menuItem('add'));
    expect(screen.getByTestId('policy-menu-add-sequence')).toBeInTheDocument();
    expect(screen.getByTestId('policy-menu-add-retry')).toBeInTheDocument();
    await userEvent.click(menuItem('add-skill'));

    await waitFor(() => expect(nodeCount()).toBe(6));
    expect(screen.getByTestId('policy-node-p_root')).toBeInTheDocument();
  });

  it('叶子节点：添加子节点与粘贴置灰并给出原因', async () => {
    render(<PolicyPanel />);
    const leaf = await screen.findByTestId('policy-node-p_hit');
    fireEvent.contextMenu(leaf);

    await screen.findByTestId('policy-context-menu');
    expect(menuItem('add')).toBeDisabled();
    expect(menuItem('add')).toHaveAttribute('title', expect.stringContaining('不能再加子节点'));
    expect(menuItem('paste')).toBeDisabled();
    expect(menuItem('paste')).toHaveAttribute('title', '剪贴板为空');
    expect(menuItem('collapse')).toBeDisabled();
  });

  it('复制子树 → 粘贴为选中节点的子节点（新 id），空画布右键不出菜单', async () => {
    render(<PolicyPanel />);
    await screen.findByTestId('policy-node-p_hit');

    fireEvent.contextMenu(screen.getByTestId('policy-node-p_hit'));
    await screen.findByTestId('policy-context-menu');
    await userEvent.click(menuItem('copy'));

    fireEvent.contextMenu(screen.getByTestId('policy-node-p_root_fallback'));
    await screen.findByTestId('policy-context-menu');
    expect(menuItem('paste')).toBeEnabled();
    await userEvent.click(menuItem('paste'));

    await waitFor(() => expect(nodeCount()).toBe(6));
    // 粘贴后选中新节点，详情里能改它的参数
    expect(screen.getByLabelText('类型')).toHaveValue('skill');

    fireEvent.contextMenu(screen.getByTestId('policy-canvas'));
    expect(screen.queryByTestId('policy-context-menu')).toBeNull();
  });

  it('快捷键：Ctrl+C 复制选中、Ctrl+V 粘贴、Delete 删除', async () => {
    render(<PolicyPanel />);
    const leaf = await screen.findByTestId('policy-node-p_hit');
    fireEvent.keyDown(leaf, { key: 'Enter' });

    fireEvent.keyDown(document.body, { key: 'c', ctrlKey: true });
    fireEvent.keyDown(screen.getByTestId('policy-node-p_root_fallback'), { key: 'Enter' });
    fireEvent.keyDown(document.body, { key: 'v', ctrlKey: true });
    await waitFor(() => expect(nodeCount()).toBe(6));

    fireEvent.keyDown(document.body, { key: 'Delete' });
    await waitFor(() => expect(nodeCount()).toBe(5));
  });

  it('折叠子树：隐藏后代、显示折叠计数并按工作流记 localStorage', async () => {
    render(<PolicyPanel />);
    await screen.findByTestId('policy-node-p_branch');
    expect(screen.getByTestId('policy-node-p_branch')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('policy-node-collapse-p_root'));

    await waitFor(() => expect(screen.queryByTestId('policy-node-p_branch')).toBeNull());
    expect(screen.queryByTestId('policy-node-p_hit')).toBeNull();
    expect(within(screen.getByTestId('policy-node-p_root')).getByText('+4')).toBeInTheDocument();
    expect(window.localStorage.getItem('gamepilot.policy-collapsed:v1:/wf')).toContain('p_root');

    fireEvent.click(screen.getByTestId('policy-node-collapse-p_root'));
    await waitFor(() => expect(screen.getByTestId('policy-node-p_branch')).toBeInTheDocument());
  });

  it('左栏新类型可加：守卫带默认结构校验提示', async () => {
    render(<PolicyPanel />);
    await screen.findByTestId('policy-node-p_root');

    await userEvent.click(screen.getByRole('button', { name: '添加守卫' }));
    await waitFor(() => expect(screen.getByTestId('policy-node-issues')).toHaveTextContent('至少需要 2 个子节点'));
    expect(screen.getByLabelText('类型')).toHaveValue('guard');
  });
});

  it('点击选中节点后直接按 Delete 删除（不需要先按 Enter）', async () => {
    render(<PolicyPanel />);
    const leaf = await screen.findByTestId('policy-node-p_hit');
    fireEvent.click(leaf);
    fireEvent.keyDown(document.body, { key: 'Delete' });
    await waitFor(() => expect(nodeCount()).toBe(4));
  });

  it('右键选中节点后按 Delete 删除', async () => {
    render(<PolicyPanel />);
    const leaf = await screen.findByTestId('policy-node-p_hit');
    fireEvent.contextMenu(leaf);
    await screen.findByTestId('policy-context-menu');
    fireEvent.keyDown(document.body, { key: 'Escape' });
    fireEvent.keyDown(document.body, { key: 'Delete' });
    await waitFor(() => expect(nodeCount()).toBe(4));
  });
