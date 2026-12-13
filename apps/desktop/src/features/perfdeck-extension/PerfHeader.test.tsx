import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PerfHeader } from './PerfHeader';

const base = {
  targetLabel: 'SM-S9480 · android',
  platform: 'android',
  apps: [{ id: 'com.x.game', name: 'Game' }],
  appId: 'com.x.game',
  running: false,
  phaseLabel: '就绪',
  tone: 'idle' as const,
  stage: '',
  sampleCount: 0,
  elapsed: '00:00',
  canExport: false,
  exporting: false,
  exportTitle: '导出',
  canLaunch: false,
  sessions: [],
  onApp: vi.fn(),
  onLaunch: vi.fn(),
  onRefresh: vi.fn(),
  onStart: vi.fn(),
  onStop: vi.fn(),
  onExport: vi.fn(),
  onExportSession: vi.fn(),
};

describe('PerfHeader', () => {
  it('starts and stops with one round icon button', () => {
    const onStart = vi.fn();
    const onStop = vi.fn();
    const { rerender } = render(<PerfHeader {...base} onStart={onStart} onStop={onStop} />);
    fireEvent.click(screen.getByRole('button', { name: '开始' }));
    expect(onStart).toHaveBeenCalledTimes(1);
    rerender(<PerfHeader {...base} running phaseLabel="采集中" sampleCount={12} onStart={onStart} onStop={onStop} />);
    expect(screen.queryByRole('button', { name: '开始' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '停止' }));
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('采集状态')).toHaveTextContent('采集中');
    expect(screen.getByLabelText('采集状态')).toHaveTextContent('12');
  });

  it('disables start until a device and an app are present', () => {
    const { rerender } = render(<PerfHeader {...base} appId="" />);
    expect(screen.getByRole('button', { name: '开始' })).toBeDisabled();
    rerender(<PerfHeader {...base} targetLabel="" />);
    expect(screen.getByRole('button', { name: '开始' })).toBeDisabled();
  });

  it('opens the history popover only when there are sessions and exports from it', () => {
    const onExportSession = vi.fn();
    const sessions = [
      { id: 's1', deviceId: 'd', caseName: 'c', package: 'com.x.game', platform: 'android', mode: 'usb', startedAt: 1e18, endedAt: null, status: 'FINISHED', sampleCount: 30 },
    ];
    const { rerender } = render(<PerfHeader {...base} />);
    expect(screen.getByRole('button', { name: '历史会话' })).toBeDisabled();
    rerender(<PerfHeader {...base} sessions={sessions} onExportSession={onExportSession} />);
    fireEvent.click(screen.getByRole('button', { name: '历史会话' }));
    fireEvent.click(screen.getByRole('button', { name: '导出 com.x.game' }));
    expect(onExportSession).toHaveBeenCalledWith('s1');
    expect(screen.queryByRole('list', { name: '历史会话' })).not.toBeInTheDocument();
  });

  it('offers a launch icon only when the app can be launched from the host', () => {
    const onLaunch = vi.fn();
    const { rerender } = render(<PerfHeader {...base} />);
    expect(screen.queryByRole('button', { name: '启动应用' })).not.toBeInTheDocument();
    rerender(<PerfHeader {...base} canLaunch onLaunch={onLaunch} />);
    fireEvent.click(screen.getByRole('button', { name: '启动应用' }));
    expect(onLaunch).toHaveBeenCalledTimes(1);
  });

  it('shows the process as a read-only chip for a PC target', () => {
    render(<PerfHeader {...base} platform="windows" appId="Game.exe(1234)" />);
    expect(screen.queryByLabelText('应用包名')).not.toBeInTheDocument();
    expect(screen.getByText('Game.exe(1234)')).toBeInTheDocument();
  });
});
