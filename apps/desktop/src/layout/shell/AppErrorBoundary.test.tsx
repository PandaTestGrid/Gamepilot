import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { devLog } from '@/lib/rpc';
import { AppErrorBoundary, reportReactError } from './AppErrorBoundary';

vi.mock('@/lib/rpc', () => ({ devLog: vi.fn() }));

function BrokenScreen(): ReactNode {
  throw new Error('Maximum update depth exceeded: test screen');
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(devLog).mockReset();
});

describe('AppErrorBoundary', () => {
  it('contains render failures, reports business component stack once and reloads only on click', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const reload = vi.fn();
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container, {
      onCaughtError: reportReactError,
      onUncaughtError: reportReactError,
    });
    await act(async () => {
      await Promise.resolve();
      root.render(
        <AppErrorBoundary onReload={reload}>
          <BrokenScreen />
        </AppErrorBoundary>,
      );
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Maximum update depth exceeded');
    expect(screen.getByRole('heading', { name: '界面发生错误' })).toBeInTheDocument();
    expect(vi.mocked(devLog)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(devLog).mock.calls[0]?.[0]).toContain('BrokenScreen');
    expect(vi.mocked(devLog).mock.calls[0]?.[0]).toContain('Component stack:');
    expect(consoleError).toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }));
    expect(reload).toHaveBeenCalledTimes(1);
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
    container.remove();
  });

  it('renders healthy children without logging or recovery controls', () => {
    render(
      <AppErrorBoundary>
        <span>正常界面</span>
      </AppErrorBoundary>,
    );
    expect(screen.getByText('正常界面')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '重新加载' })).not.toBeInTheDocument();
    expect(devLog).not.toHaveBeenCalled();
  });

  it('reporting cannot throw if the application logger is broken', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.mocked(devLog).mockImplementation(() => {
      throw new Error('logger unavailable');
    });
    expect(() =>
      reportReactError(new Error('render failure'), { componentStack: '\n at DevicePanel' }),
    ).not.toThrow();
  });

  it('uncaught root callback retains the component stack in console and frontend logs', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const error = new Error('uncaught root error');
    reportReactError(error, { componentStack: '\n at DeviceToolbar' });
    expect(consoleError).toHaveBeenCalledWith('[react] UI failure', error, 'at DeviceToolbar');
    expect(vi.mocked(devLog).mock.calls[0]?.[0]).toContain('DeviceToolbar');
  });
});
