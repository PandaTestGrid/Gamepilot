import { act, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { ExtensionWorkbench } from './ExtensionWorkbench';
import { useExtensionWorkbench } from './extension-workbench.store';
import { useWorkspaceModeStore } from '@/stores/workspace-mode.store';
import { listExtensions } from '@/lib/rpc/extensions';
import { isTauriEnv, openPaneWindow } from '@/lib/window/windows';

vi.mock('@/lib/rpc/extensions', () => ({ listExtensions: vi.fn() }));
vi.mock('./ExtensionPanelHost', () => ({ ExtensionPanelHost: () => <div>Unexpected extension view</div> }));
vi.mock('@/lib/window/windows', () => ({ isTauriEnv: vi.fn(), openPaneWindow: vi.fn() }));

const view = { id: 'p', title: 'Tool' };
const info = {
  id: 'e',
  name: 'E',
  version: '1.0.0',
  installed: true,
  enabled: true,
  manifestVersion: 2,
  apiVersion: 1,
  engines: { gamepilot: '>=0.2.0' },
  platforms: ['windows-x64'],
  commands: [],
  views: [view],
  runtime: { type: 'python' as const, status: 'inactive' as const },
};

beforeEach(() => {
  localStorage.clear();
  useExtensionWorkbench.setState({ panels: [], activeKey: null });
  useWorkspaceModeStore.setState({ mode: null });
  vi.mocked(isTauriEnv).mockReturnValue(false);
  vi.mocked(openPaneWindow).mockReset();
  vi.mocked(openPaneWindow).mockResolvedValue(undefined);
  vi.mocked(listExtensions).mockResolvedValue({ root: '', extensions: [info] });
});

it('preserves children without adding an extension menu strip', async () => {
  act(() => useExtensionWorkbench.getState().open('e', view));
  const { container } = render(<ExtensionWorkbench><div>Core workspace</div></ExtensionWorkbench>);
  await act(async () => { await Promise.resolve(); });
  expect(listExtensions).toHaveBeenCalled();
  expect(container.querySelector('details')).toBeNull();
  expect(screen.getByText('Core workspace')).toBeInTheDocument();
  expect(useExtensionWorkbench.getState().panels).toEqual([
    { extensionId: 'e', panel: view, location: 'center' },
  ]);
});

it('打开扩展视图 = 在编辑区新开并激活一个标签；关闭时回到工作流', () => {
  act(() => useExtensionWorkbench.getState().open('e', view));
  expect(useWorkspaceModeStore.getState().mode).toBe('extension');
  expect(useExtensionWorkbench.getState().activeKey).toBe('e/p');
  act(() => useExtensionWorkbench.getState().close('e', 'p'));
  expect(useWorkspaceModeStore.getState().mode).toBeNull();
  expect(useExtensionWorkbench.getState().activeKey).toBeNull();
});

it('prunes disabled views after extensions change', async () => {
  render(<ExtensionWorkbench><div>Core workspace</div></ExtensionWorkbench>);
  await act(async () => { await Promise.resolve(); });
  act(() => useExtensionWorkbench.getState().open('e', view));
  vi.mocked(listExtensions).mockResolvedValue({ root: '', extensions: [{ ...info, enabled: false }] });
  await act(async () => {
    window.dispatchEvent(new Event('gamepilot:extensions-changed'));
    await Promise.resolve();
  });
  await waitFor(() => expect(useExtensionWorkbench.getState().panels).toHaveLength(0));
});
