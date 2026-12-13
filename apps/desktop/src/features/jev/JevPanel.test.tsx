import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/jev/jev-rpc', () => ({
  jevGet: vi.fn(),
  jevSave: vi.fn(),
  jevTest: vi.fn(),
  jevRunStart: vi.fn(),
  jevRunStop: vi.fn(),
  jevRunStatus: vi.fn(),
}));

import { JevPanel } from '@/features/jev/JevPanel';
import { WorkflowRunControl } from '@/layout/run/WorkflowRunControl';
import { jevGet, jevRunStart, jevRunStatus, jevRunStop, jevSave } from '@/lib/jev/jev-rpc';
import type { JevAutomation } from '@/lib/jev/types';
import { useDeviceStore } from '@/stores/device.store';
import { useEventStore } from '@/stores/event.store';
import { useJevModelStore } from '@/stores/jevModel.store';
import { useSessionStore } from '@/stores/session.store';
import { useToastStore } from '@/stores/toast.store';
import { useUiStore } from '@/stores/ui.store';
import type { TraceEventType } from '@/types';

const SAVED: JevAutomation = {
  version: 1,
  goal: '打副本',
  recognizers: [],
  intervalMs: 800,
  confidence: 0.55,
  maxSteps: 200,
  actions: [{ id: 'ja_tap', label: '点击', kind: 'tap', target: { kind: 'fixed-point', x: 0.5, y: 0.5 } }],
  questions: [],
};

const IDLE = { running: false, workflowRoot: '/wf', runId: null, status: 'idle' };
function renderJev(): ReturnType<typeof render> {
  return render(
    <>
      <JevPanel />
      <WorkflowRunControl kind="jev" />
    </>,
  );
}

const CONFIG = {
  baseUrl: 'https://tokenapi.example/v1/systemone',
  model: 'typesafe/jev-1.14.0',
  apiKey: 'key-1',
};

const getMock = vi.mocked(jevGet);
const saveMock = vi.mocked(jevSave);
const runStartMock = vi.mocked(jevRunStart);
const runStopMock = vi.mocked(jevRunStop);
const runStatusMock = vi.mocked(jevRunStatus);

function engineEvent(type: string, seq: number, message: string, runId: string) {
  return {
    deviceId: 'dev',
    seq,
    ts: 1700000000 + seq,
    type: type as unknown as TraceEventType,
    node: null,
    edge: null,
    message,
    extra: { runId },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  useDeviceStore.setState({ activeId: 'dev', devices: [] });
  useEventStore.setState({ events: {}, filter: 'all', seq: 0 });
  useSessionStore.setState({ currentWorkflow: { root: '/wf', name: '测试' } as never });
  useUiStore.setState({ settingsOpen: false });
  useToastStore.setState({ toasts: [] });
  useJevModelStore.setState({ config: { ...CONFIG } });
  getMock.mockResolvedValue({ exists: true, path: '/wf/jev.json', automation: SAVED });
  saveMock.mockImplementation((automation) =>
    Promise.resolve({ ok: true, path: '/wf/jev.json', automation }),
  );
  runStatusMock.mockResolvedValue(IDLE);
  runStartMock.mockResolvedValue({
    running: true,
    workflowRoot: '/wf',
    runId: 'run-1',
    status: 'running',
    step: 1,
  });
  runStopMock.mockResolvedValue({ running: false, workflowRoot: '/wf', runId: 'run-1', status: 'idle' });
});

describe('Jev 积木面板', () => {
  it('读取 jev.json：积木、目标回填；没有手动保存按钮', async () => {
    renderJev();

    expect(await screen.findByTestId('jev-node-ja_tap')).toBeInTheDocument();
    expect(screen.getByLabelText('目标')).toHaveValue('打副本');
    expect(screen.queryByRole('button', { name: '保存' })).toBeNull();
    expect(screen.getByTestId('jev-decision-log')).toBeInTheDocument();
  });

  it('改目标后 300ms 防抖自动保存成引擎文档', async () => {
    renderJev();
    const goal = await screen.findByLabelText('目标');
    // jev.json 读完前输入框是 disabled；等就绪再改值，避免事件被吃掉。
    await waitFor(() => expect(goal).toBeEnabled());

    fireEvent.change(goal, { target: { value: '打 boss' } });
    expect(goal).toHaveValue('打 boss');
    // 防抖期间可能先落一次旧文档；等到最后一次保存带上完整目标。
    await waitFor(() => {
      const latest = saveMock.mock.calls.at(-1)?.[0];
      expect(latest?.goal).toBe('打 boss');
    });
    const payload = saveMock.mock.calls.at(-1)?.[0] as JevAutomation;
    expect(payload.actions).toHaveLength(1);
  });

  it('从左栏添加等待积木：出现在画布并自动落盘', async () => {
    renderJev();
    await screen.findByTestId('jev-node-ja_tap');

    await userEvent.click(screen.getByRole('button', { name: '添加等待' }));

    await waitFor(() => expect(document.querySelectorAll('[data-jev-block-id]')).toHaveLength(2));
    await waitFor(() => expect(saveMock).toHaveBeenCalled());
    const payload = saveMock.mock.calls.at(-1)?.[0] as JevAutomation;
    const wait = payload.actions.find((action) => action.kind === 'wait');
    expect(wait).toMatchObject({ kind: 'wait', ms: 1000 });
  });

  it('删除选中的积木会从画布移除并自动保存', async () => {
    renderJev();
    const node = await screen.findByTestId('jev-node-ja_tap');
    fireEvent.click(node);

    await userEvent.click(screen.getByRole('button', { name: '删除积木' }));

    await waitFor(() => expect(screen.queryByTestId('jev-node-ja_tap')).toBeNull());
    await waitFor(() => expect(saveMock).toHaveBeenCalled());
    const payload = saveMock.mock.calls.at(-1)?.[0] as JevAutomation;
    expect(payload.actions).toEqual([]);
  });

  it('运行前带 provider 启动；运行中锁编辑，停止带 runId', async () => {
    renderJev();
    const start = await screen.findByRole('button', { name: '运行Jev' });
    await waitFor(() => expect(start).toBeEnabled());

    fireEvent.click(start);
    await waitFor(() =>
      expect(runStartMock).toHaveBeenCalledWith({
        deviceId: 'dev',
        workflowRoot: '/wf',
        provider: { baseUrl: CONFIG.baseUrl, model: CONFIG.model, apiKey: CONFIG.apiKey },
      }),
    );

    expect(await screen.findByRole('button', { name: '停止Jev' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '添加点击' })).toBeDisabled();
    expect(screen.getByLabelText('目标')).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: '停止Jev' }));
    await waitFor(() =>
      expect(runStopMock).toHaveBeenCalledWith({
        deviceId: 'dev',
        workflowRoot: '/wf',
        runId: 'run-1',
      }),
    );
  });

  it('运行前先 flush 未落盘改动，再启动', async () => {
    renderJev();
    const goal = await screen.findByLabelText('目标');
    await waitFor(() => expect(goal).toBeEnabled());
    fireEvent.change(goal, { target: { value: '新目标' } });
    const start = screen.getByRole('button', { name: '运行Jev' });
    await waitFor(() => expect(start).toBeEnabled());

    fireEvent.click(start);

    await waitFor(() => expect(runStartMock).toHaveBeenCalled());
    expect(saveMock).toHaveBeenCalled();
    const payload = saveMock.mock.calls.at(-1)?.[0];
    expect(payload?.goal).toBe('新目标');
    expect(saveMock.mock.invocationCallOrder[0]).toBeLessThan(
      runStartMock.mock.invocationCallOrder[0] ?? Number.MAX_SAFE_INTEGER,
    );
  });

  it('未配置 API Key：运行置灰，给可点击的「去设置 → Jev 模型」', async () => {
    useJevModelStore.setState({ config: { ...CONFIG, apiKey: '' } });
    renderJev();

    const settingsLink = await screen.findByRole('button', { name: '去设置 → AI 自动' });
    expect(screen.getByRole('button', { name: '运行Jev' })).toBeDisabled();
    fireEvent.click(settingsLink);
    expect(useUiStore.getState().settingsOpen).toBe(true);
    expect(useUiStore.getState().settingsTab).toBe('jev');
    expect(runStartMock).not.toHaveBeenCalled();
  });

  it('没有设备：运行置灰并显示原因', async () => {
    useDeviceStore.setState({ activeId: '', devices: [] });
    renderJev();

    expect(await screen.findByTestId('jev-run-reason')).toHaveTextContent('未连接设备');
    expect(screen.getByRole('button', { name: '运行Jev' })).toBeDisabled();
  });

  it('答案引用没接上问题：拦在运行前，提示中文原因且不启动', async () => {
    getMock.mockResolvedValue({
      exists: true,
      path: '/wf/jev.json',
      automation: {
        ...SAVED,
        questions: [],
        actions: [
          { id: 'ja_bad', label: '点击', kind: 'tap', target: { kind: 'answer', questionId: 'missing' } },
        ],
      },
    });
    renderJev();
    const start = await screen.findByRole('button', { name: '运行Jev' });
    await waitFor(() => expect(start).toBeEnabled());

    fireEvent.click(start);

    await waitFor(() =>
      expect(
        useToastStore
          .getState()
          .toasts.map((item) => item.message)
          .join('\n'),
      ).toContain('只能连接选择题'),
    );
    expect(runStartMock).not.toHaveBeenCalled();
    expect(saveMock).not.toHaveBeenCalled();
  });

  it('决策日志只显示当前 runId 的 jev_* 事件', async () => {
    runStatusMock.mockResolvedValue({
      running: true,
      workflowRoot: '/wf',
      runId: 'run-1',
      status: 'running',
      step: 2,
    });
    renderJev();
    await screen.findByTestId('jev-node-ja_tap');

    act(() => {
      useEventStore
        .getState()
        .appendEngineEvents([
          engineEvent('jev_answer', 1, '选左边', 'run-1'),
          engineEvent('jev_answer', 2, '旧记录', 'run-2'),
          engineEvent('flow_started', 3, '工作流事件', 'run-1'),
        ]);
    });

    expect(await screen.findByText('选左边')).toBeInTheDocument();
    expect(screen.queryByText('旧记录')).toBeNull();
    expect(screen.queryByText('工作流事件')).toBeNull();
  });

  it('决策日志可以折叠：收起后只剩标题行，再展开恢复', async () => {
    renderJev();
    await screen.findByTestId('jev-node-ja_tap');
    expect(screen.getByTestId('jev-decision-log-body')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '收起决策日志' }));
    expect(screen.queryByTestId('jev-decision-log-body')).toBeNull();
    expect(screen.getByTestId('jev-decision-log')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '展开决策日志' }));
    expect(screen.getByTestId('jev-decision-log-body')).toBeInTheDocument();
  });

  it('详情跟着选中积木出现，关闭详情会取消选中并收起右栏', async () => {
    renderJev();
    const node = await screen.findByTestId('jev-node-ja_tap');
    expect(screen.queryByTestId('jev-inspector')).toBeNull();

    fireEvent.click(node);
    expect(await screen.findByTestId('jev-inspector')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '关闭详情' }));
    await waitFor(() => expect(screen.queryByTestId('jev-inspector')).toBeNull());
  });

  it('左栏模块可以收起/展开', async () => {
    renderJev();
    await screen.findByTestId('jev-node-ja_tap');
    expect(screen.getByTestId('jev-palette')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('jev-palette-toggle'));
    expect(screen.getByTestId('jev-palette-toggle').getAttribute('title')).toContain('展开模块栏');
    fireEvent.click(screen.getByTestId('jev-palette-toggle'));
    expect(screen.getByTestId('jev-palette-toggle').getAttribute('title')).toContain('收起模块栏');
  });

  it('空画布给起手模板：点「最小自动化」生成问题和动作并自动保存', async () => {
    getMock.mockResolvedValue({ exists: false, path: '', automation: null });
    renderJev();

    expect(await screen.findByTestId('jev-empty-state')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '最小自动化' }));

    expect(await screen.findByTestId('jev-node-jq_pick')).toBeInTheDocument();
    expect(screen.getByTestId('jev-node-ja_tap')).toBeInTheDocument();
    expect(screen.queryByTestId('jev-empty-state')).toBeNull();
    await waitFor(() =>
      expect(
        saveMock.mock.calls.some(
          (call) => call[0].actions.some((action) => action.id === 'ja_tap'),
        ),
      ).toBe(true),
    );
  });
});
