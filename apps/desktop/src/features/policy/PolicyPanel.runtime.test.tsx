import { fireEvent, render, screen, waitFor } from '@testing-library/react';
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
  policyRunStatus: vi.fn(),
}));

import { PolicyPanel } from '@/features/policy/PolicyPanel';
import { policyGet, policyRunStatus } from '@/lib/policy/policy-rpc';
import { useDeviceStore } from '@/stores/device.store';
import { useEventStore } from '@/stores/event.store';
import { useSessionStore } from '@/stores/session.store';
import type { TraceEventView } from '@/types';

const TREE = {
  version: 1,
  root: {
    id: 'p_root',
    type: 'root',
    label: '根',
    children: [
      {
        id: 'p_root_fallback',
        type: 'selector',
        label: '主循环',
        children: [
          {
            id: 'p_hit',
            type: 'skill',
            label: '攻击',
            params: { action: { type: 'click', x: 0.5, y: 0.5 } },
          },
        ],
      },
    ],
  },
};

const RUNNING = {
  running: true,
  workflowRoot: '/wf',
  runId: 'run-1',
  status: 'running',
  nodes: {
    p_root: { status: 'running', ms: 12, totalMs: 34, error: null },
    p_root_fallback: { status: 'running', ms: 3, totalMs: 34, error: null },
    p_hit: { status: 'failure', ms: 5, totalMs: 5, error: '找不到目标' },
  },
};

function event(
  seq: number,
  type: string,
  extra: Record<string, unknown> = {},
  node = '',
): TraceEventView {
  return {
    deviceId: 'dev',
    seq,
    ts: 1700000000 + seq,
    type: type as unknown as TraceEventView['type'],
    node: node || null,
    edge: null,
    message: '',
    workflowRoot: '/wf',
    extra: { runId: 'run-1', ...extra },
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  useDeviceStore.setState({ activeId: 'dev' });
  useSessionStore.setState({ currentWorkflow: { root: '/wf', name: '测试' } as never });
  useEventStore.setState({ events: {}, filter: 'all', seq: 0 });
  window.localStorage.clear();
  vi.mocked(policyGet).mockResolvedValue({ exists: true, path: '/wf/policy.json', policy: TREE });
  vi.mocked(policyRunStatus).mockResolvedValue(RUNNING);
});

describe('策略运行态（新 nodes 快照）', () => {
  it('画布显示当前执行节点与耗时；失败节点带原因；运行日志列出节点事件', async () => {
    useEventStore.setState({
      events: {
        dev: [
          event(1, 'policy_started'),
          event(2, 'policy_node_status', { status: 'running', ms: 12, totalMs: 34 }, 'p_root'),
          event(3, 'policy_node_status', { status: 'running', ms: 3, totalMs: 34 }, 'p_root_fallback'),
          event(4, 'policy_node_status', { status: 'failure', ms: 5, totalMs: 5, error: '找不到目标' }, 'p_hit'),
        ],
      },
      filter: 'all',
      seq: 4,
    });
    render(<PolicyPanel />);
    await screen.findByTestId('policy-node-p_root');

    expect(await screen.findByTestId('policy-node-runtime-p_root')).toHaveAttribute(
      'title',
      expect.stringContaining('12ms'),
    );

    // 失败节点：卡片状态点 + title 里带原因
    const failedCard = screen.getByTestId('policy-node-runtime-p_hit');
    await waitFor(() =>
      expect(failedCard).toHaveAttribute('title', expect.stringContaining('找不到目标')),
    );

    // 运行日志：开始运行 / 节点状态 / 耗时 / 失败原因
    const log = await screen.findByTestId('policy-run-log-body');
    expect(log).toHaveTextContent('开始运行');
    expect(log).toHaveTextContent('主循环');
    expect(log).toHaveTextContent('运行中');
    expect(log).toHaveTextContent('12ms');
    expect(log).toHaveTextContent('攻击');
    expect(log).toHaveTextContent('失败');
    expect(log).toHaveTextContent('找不到目标');

    // 选中失败节点：详情里显示耗时与失败原因
    fireEvent.keyDown(screen.getByTestId('policy-node-p_hit'), { key: 'Enter' });
    await waitFor(() => expect(screen.getByTestId('policy-inspector-error')).toHaveTextContent('找不到目标'));
    expect(screen.getByTestId('policy-inspector-ms')).toHaveTextContent('5 ms');
    expect(screen.getByLabelText('名称')).toHaveValue('攻击');
  });

  it('兼容旧引擎：nodes 只有字符串 status 时仍显示状态、不显示耗时', async () => {
    vi.mocked(policyRunStatus).mockResolvedValue({
      ...RUNNING,
      nodes: { p_root: 'running', p_hit: 'failed' },
    });
    render(<PolicyPanel />);
    await screen.findByTestId('policy-node-p_root');

    expect(await screen.findByTestId('policy-node-runtime-p_hit')).toHaveTextContent('失败');
    expect(screen.queryByText(/\d+ms/)).toBeNull();
  });
});
