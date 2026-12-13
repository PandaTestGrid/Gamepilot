import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { StartupApp } from '@/layout/shell/StartupApp';
import { useEngineStore } from '@/stores/engine.store';

const { invoke } = vi.hoisted(() => ({
  invoke: vi.fn((command: string): Promise<unknown> =>
    command === 'finish_startup' ? Promise.resolve() : Promise.resolve({}),
  ),
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(() => Promise.resolve(() => undefined)),
}));

beforeEach(() => {
  invoke.mockClear();
  useEngineStore.setState({
    status: 'connecting',
    info: '正在启动引擎',
    notifications: [],
    missingMethods: [],
  });
});

describe('StartupApp', () => {
  it('通知订阅未完成也开始握手', () => {
    const init = vi.spyOn(useEngineStore.getState(), 'init').mockReturnValue(new Promise(() => {}));
    const check = vi.spyOn(useEngineStore.getState(), 'selfCheck').mockResolvedValue();
    const view = render(<StartupApp />);
    expect(check).toHaveBeenCalled();
    view.unmount();
    init.mockRestore();
    check.mockRestore();
  });

  it('切换窗口失败显示错误并允许重试', async () => {
    invoke.mockImplementation((command: string) =>
      command === 'finish_startup' ? Promise.reject(new Error('窗口显示失败')) : Promise.resolve({}),
    );
    const check = vi.spyOn(useEngineStore.getState(), 'selfCheck').mockResolvedValue();
    useEngineStore.setState({ status: 'ready' });
    const view = render(<StartupApp />);
    await screen.findByText('窗口显示失败');
    const count = invoke.mock.calls.filter(([command]) => command === 'finish_startup').length;
    fireEvent.click(screen.getByRole('button', { name: /重试/ }));
    await waitFor(() =>
      expect(invoke.mock.calls.filter(([command]) => command === 'finish_startup').length).toBeGreaterThan(
        count,
      ),
    );
    view.unmount();
    check.mockRestore();
    invoke.mockImplementation(() => Promise.resolve({}));
  });
  it('引擎未就绪时不显示主窗口，ready 后只切换一次', async () => {
    const view = render(<StartupApp />);
    expect(invoke).not.toHaveBeenCalledWith('finish_startup');

    useEngineStore.setState({ status: 'ready', info: 'engine ready' });
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('finish_startup'));

    view.rerender(<StartupApp />);
    await Promise.resolve();
    expect(invoke.mock.calls.filter(([command]) => command === 'finish_startup')).toHaveLength(1);
  });
});
