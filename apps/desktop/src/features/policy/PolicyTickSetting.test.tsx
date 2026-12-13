import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/rpc', () => ({
  graphGet: vi.fn(),
  graphSave: vi.fn(),
}));

import { graphGet, graphSave } from '@/lib/rpc';
import { PolicyTickSetting } from '@/features/policy/PolicyTickSetting';
import { useToastStore } from '@/stores/toast.store';

const getMock = vi.mocked(graphGet);
const saveMock = vi.mocked(graphSave);

const GRAPH = {
  version: 4,
  defaults: { tick_ms: 200, vote: 2 },
  recognizers: {},
  nodes: [],
  edges: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  useToastStore.setState({ toasts: [] });
  getMock.mockResolvedValue(GRAPH);
  saveMock.mockImplementation((payload) => Promise.resolve(payload));
});

describe('策略 Tick 间隔设置', () => {
  it('读取 defaults.tick_every_frames；改成每 3 帧写回工作流 defaults', async () => {
    render(<PolicyTickSetting workflowRoot="/wf" />);
    const select = await screen.findByLabelText('Tick 间隔');
    await waitFor(() => expect(select).toBeEnabled());
    expect(select).toHaveValue('1');

    fireEvent.change(select, { target: { value: '3' } });
    await waitFor(() => expect(saveMock).toHaveBeenCalled());
    const payload = saveMock.mock.calls.at(-1)?.[0] as {
      defaults: Record<string, unknown>;
    };
    expect(payload.defaults).toMatchObject({ tick_every_frames: 3, tick_ms: 200, vote: 2 });
  });

  it('已有非预设帧数时保留为选项', async () => {
    getMock.mockResolvedValue({ ...GRAPH, defaults: { ...GRAPH.defaults, tick_every_frames: 7 } });
    render(<PolicyTickSetting workflowRoot="/wf" />);
    const select = await screen.findByLabelText('Tick 间隔');
    await waitFor(() => expect(select).toHaveValue('7'));
    expect(screen.getByRole('option', { name: '每 7 帧' })).toBeInTheDocument();
  });
});
