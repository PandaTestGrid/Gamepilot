import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PerfDeckApp } from './PerfDeckApp';

const mock = vi.hoisted(() => ({
  readDevices: vi.fn(),
  readApps: vi.fn(),
  readMetrics: vi.fn(),
  readSessions: vi.fn(),
  startSession: vi.fn(),
  readJob: vi.fn(),
  pollSamples: vi.fn(),
  stopSession: vi.fn(),
  exportSession: vi.fn(),
  cancelJob: vi.fn(),
}));

vi.mock('./perf-client', () => ({
  readDevices: mock.readDevices,
  readApps: mock.readApps,
  readMetrics: mock.readMetrics,
  listSessions: mock.readSessions,
  startSession: mock.startSession,
  readJob: mock.readJob,
  pollSamples: mock.pollSamples,
  stopSession: mock.stopSession,
  exportSession: mock.exportSession,
  cancelJob: mock.cancelJob,
  isStaleEngineError: () => false,
}));
vi.mock('./PerfChartStack', () => ({ PerfChartStack: () => null }));
vi.mock('@/lib/rpc/device-apps', () => ({
  listDeviceApps: vi.fn(() => Promise.resolve({ apps: [{ packageName: 'com.x.game', name: 'Game' }] })),
}));

const sdk = { invoke: vi.fn() };

beforeEach(() => {
  vi.clearAllMocks();
  mock.readDevices.mockResolvedValue([
    { id: 'R5GL', platform: 'android', name: 'SM-S9480', model: 'SM-S9480', brand: 'samsung', wifi: true },
  ]);
  mock.readApps.mockResolvedValue([{ id: 'com.x.game', name: '' }]);
  mock.readMetrics.mockResolvedValue([
    { key: 'fps', label: 'FPS', unit: '', group: 'FPS', csvColumn: 'Fps', chart: 'series', default: true },
  ]);
  mock.readSessions.mockResolvedValue([]);
  mock.startSession.mockResolvedValue({ jobId: 'job-1', sessionId: 'sess-1' });
  mock.readJob.mockResolvedValue({ id: 'job-1', kind: 'start', state: 'running', stage: '初始化', progress: 20 });
  mock.pollSamples.mockResolvedValue({ cursor: 0, running: true, state: 'running', samples: [], screenshots: [] });
});

describe('PerfDeckApp', () => {
  it('loads devices and starts a session for the chosen package', async () => {
    const view = render(<PerfDeckApp sdk={sdk} />);
    await waitFor(() => expect(mock.readDevices).toHaveBeenCalled());
    const app = await screen.findByLabelText('应用包名');
    fireEvent.change(app, { target: { value: 'com.x.game' } });
    const start = screen.getByRole('button', { name: '开始' });
    await waitFor(() => expect(start).toBeEnabled());
    fireEvent.click(start);
    await waitFor(() =>
      expect(mock.startSession).toHaveBeenCalledWith(sdk, {
        deviceId: 'R5GL',
        platform: 'android',
        package: 'com.x.game',
        mode: 'wifi',
        metrics: ['fps'],
      }),
    );
    view.unmount();
  });

  it('does not call the collector when no package is selected', async () => {
    const view = render(<PerfDeckApp sdk={sdk} />);
    await waitFor(() => expect(mock.readDevices).toHaveBeenCalled());
    const start = screen.getByRole('button', { name: '开始' });
    expect(start).toBeDisabled();
    fireEvent.click(start);
    expect(mock.startSession).not.toHaveBeenCalled();
    view.unmount();
  });
});
