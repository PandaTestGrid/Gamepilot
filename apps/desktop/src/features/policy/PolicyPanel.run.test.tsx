import { fireEvent, render, screen, waitFor } from '@testing-library/react';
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
  policyRunStart: vi.fn(),
  policyRunStop: vi.fn(),
  policyRunStatus: vi.fn(),
}));
import { PolicyPanel } from './PolicyPanel';
import { WorkflowRunControl } from '@/layout/run/WorkflowRunControl';
import {
  policyGet,
  policySave,
  policyRunStart,
  policyRunStatus,
  policyRunStop,
} from '@/lib/policy/policy-rpc';
import { useDeviceStore } from '@/stores/device.store';
import { useSessionStore } from '@/stores/session.store';
import { useToastStore } from '@/stores/toast.store';

const tree = {
  version: 1,
  root: { id: 'p_root', type: 'skill', params: { action: { type: 'click', x: 0.5, y: 0.5 } } },
};
const idle = { running: false, workflowRoot: '/wf', runId: '', status: 'idle' };

/** 面板错误统一走右下角 toast：断言 toast 文案（不再有面板内错误条）。 */
function toastText(): string {
  return useToastStore.getState().toasts.map((item) => item.message).join('\n');
}

beforeEach(() => {
  vi.resetAllMocks();
  useDeviceStore.setState({ activeId: 'dev' });
  useSessionStore.setState({ currentWorkflow: { root: '/wf', name: '测试' } as never });
  useToastStore.setState({ toasts: [] });
  window.localStorage.clear();
  vi.mocked(policyGet).mockResolvedValue({ exists: true, path: '/wf/policy.json', policy: tree });
  vi.mocked(policySave).mockImplementation((policy) =>
    Promise.resolve({ ok: true, path: '/wf/policy.json', policy }),
  );
  vi.mocked(policyRunStatus).mockResolvedValue(idle);
  vi.mocked(policyRunStart).mockResolvedValue({ ...idle, running: true, runId: 'run-1', status: 'running' });
  vi.mocked(policyRunStop).mockResolvedValue(idle);
});

describe('策略运行入口', () => {
  it('运行前自动 flush 并锁住编辑；停止走同一设备与工作流', async () => {
    render(
      <>
        <PolicyPanel />
        <WorkflowRunControl kind="policy" />
      </>,
    );
    const start = await screen.findByRole('button', { name: '运行策略' });
    await waitFor(() => expect(start).toBeEnabled());
    fireEvent.click(start);
    const stop = await screen.findByRole('button', { name: '停止策略' });
    expect(policyRunStart).toHaveBeenCalledWith({ deviceId: 'dev', workflowRoot: '/wf' });
    expect(screen.getByRole('button', { name: '添加动作' })).toBeDisabled();
    expect(screen.getByLabelText('名称')).toBeDisabled();
    fireEvent.click(stop);
    await waitFor(() =>
      expect(policyRunStop).toHaveBeenCalledWith({ deviceId: 'dev', workflowRoot: '/wf', runId: 'run-1' }),
    );
  });

  it('保存失败不启动旧策略', async () => {
    vi.mocked(policySave).mockRejectedValue(new Error('磁盘不可写'));
    render(
      <>
        <PolicyPanel />
        <WorkflowRunControl kind="policy" />
      </>,
    );
    const start = await screen.findByRole('button', { name: '运行策略' });
    await waitFor(() => expect(start).toBeEnabled());

    const name = screen.getByLabelText('名称');
    await userEvent.type(name, '改');
    fireEvent.click(start);

    await waitFor(() => expect(toastText()).toContain('磁盘不可写'));
    expect(policyRunStart).not.toHaveBeenCalled();
  });

  it('非法空组合不可启动', async () => {
    vi.mocked(policyGet).mockResolvedValue({
      exists: true,
      path: '/wf/policy.json',
      policy: { version: 1, root: { id: 'root', type: 'sequence', children: [] } },
    });
    render(
      <>
        <PolicyPanel />
        <WorkflowRunControl kind="policy" />
      </>,
    );
    const start = await screen.findByRole('button', { name: '运行策略' });
    await waitFor(() => expect(start).toBeEnabled());
    fireEvent.click(start);
    await waitFor(() => expect(toastText()).toContain('至少需要'));
    expect(policyRunStart).not.toHaveBeenCalled();
    expect(policySave).not.toHaveBeenCalled();
  });

  it('识别条件还没选图时拦在运行前，不启动', async () => {
    vi.mocked(policyGet).mockResolvedValue({
      exists: true,
      path: '/wf/policy.json',
      policy: {
        version: 1,
        root: { id: 'root', type: 'compare', params: { items: [{ key: '' }], mode: 'all' } },
      },
    });
    render(
      <>
        <PolicyPanel />
        <WorkflowRunControl kind="policy" />
      </>,
    );
    const start = await screen.findByRole('button', { name: '运行策略' });
    await waitFor(() => expect(start).toBeEnabled());
    fireEvent.click(start);
    await waitFor(() => expect(toastText()).toContain('还没有选识别器'));
    expect(policyRunStart).not.toHaveBeenCalled();
  });

  it('重开面板恢复引擎运行态，另一工作流的运行不能被误停', async () => {
    vi.mocked(policyRunStatus).mockResolvedValue({
      ...idle,
      workflowRoot: '/other',
      running: true,
      runId: 'other',
    });
    render(
      <>
        <PolicyPanel />
        <WorkflowRunControl kind="policy" />
      </>,
    );
    const stop = await screen.findByRole('button', { name: '停止策略' });
    expect(stop).toBeDisabled();
  });
});
