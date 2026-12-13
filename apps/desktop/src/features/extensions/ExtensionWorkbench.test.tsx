import { act, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { ExtensionWorkbench } from './ExtensionWorkbench';
import { useExtensionWorkbench } from './extension-workbench.store';
import { useWorkspaceModeStore } from '@/stores/workspace-mode.store';
import { listExtensions } from '@/lib/rpc/extensions';
import { isTauriEnv, openPaneWindow } from '@/lib/window/windows';

vi.mock('@/lib/rpc/extensions', () => ({ listExtensions: vi.fn() }));
vi.mock('./ExtensionPanelHost', () => ({ ExtensionPanelHost: () => <div>Unexpected extension panel</div> }));
vi.mock('@/lib/window/windows', () => ({ isTauriEnv: vi.fn(), openPaneWindow: vi.fn() }));

const panel = { id: 'p', title: 'Tool', entry: 'index.html', location: 'left' as const };
const info = { id: 'e', name: 'E', version: '1', installed: true, enabled: true, panels: [panel], commands: [{ id: 'open', title: 'Open tool', panel: 'p' }], permissions: [] };

beforeEach(() => {
  localStorage.clear();
  useExtensionWorkbench.setState({ panels: [], activeKey: null });
  useWorkspaceModeStore.setState({ mode: null });
  vi.mocked(isTauriEnv).mockReturnValue(false);
  vi.mocked(openPaneWindow).mockReset();
  vi.mocked(openPaneWindow).mockResolvedValue(undefined);
  vi.mocked(listExtensions).mockResolvedValue({ root: '', extensions: [info] });
});

it('preserves children without adding an extension menu strip or fixed outlet', async () => {
  act(() => useExtensionWorkbench.getState().open('e', panel));
  const { container } = render(<ExtensionWorkbench><div>Core workspace</div></ExtensionWorkbench>);
  await act(async () => { await Promise.resolve(); });
  expect(listExtensions).toHaveBeenCalled();
  expect(container.querySelector('details')).toBeNull();
  expect(screen.queryByText('扩展', { exact: true })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '管理扩展…', hidden: true })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Open tool', hidden: true })).not.toBeInTheDocument();
  expect(screen.getByText('Core workspace')).toBeInTheDocument();
  expect(useExtensionWorkbench.getState().panels).toEqual([{ extensionId: 'e', panel, location: 'left' }]);
  expect(screen.queryByText('Unexpected extension frame')).not.toBeInTheDocument();
  expect(container.querySelector('aside')).toBeNull();
  expect(screen.queryByLabelText('面板位置 Tool')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '关闭扩展面板 Tool' })).not.toBeInTheDocument();
});

it('打开扩展面板 = 在编辑区新开并激活一个标签；关闭时回到工作流', () => {
  act(() => useExtensionWorkbench.getState().open('e', panel));
  expect(useWorkspaceModeStore.getState().mode).toBe('extension');
  expect(useExtensionWorkbench.getState().activeKey).toBe('e/p');
  act(() => useExtensionWorkbench.getState().close('e', 'p'));
  expect(useWorkspaceModeStore.getState().mode).toBeNull();
  expect(useExtensionWorkbench.getState().activeKey).toBeNull();
});

it('旧版本记下的「独立窗口」位置不再生效', () => {
  localStorage.setItem('gamepilot:extension-location:e/p', 'window');
  act(() => useExtensionWorkbench.getState().open('e', panel));
  expect(useExtensionWorkbench.getState().panels[0]!.location).toBe('left');
});

it('falls back from native window placement in browser preview and prunes disabled panels', async () => {
  render(<ExtensionWorkbench><div>Core workspace</div></ExtensionWorkbench>);
  await act(async () => { await Promise.resolve(); });
  act(() => useExtensionWorkbench.getState().open('e', { ...panel, location: 'window' }));
  await waitFor(() => expect(useExtensionWorkbench.getState().panels[0]!.location).toBe('right'));
  expect(openPaneWindow).not.toHaveBeenCalled();
  vi.mocked(listExtensions).mockResolvedValue({ root: '', extensions: [{ ...info, enabled: false }] });
  await act(async () => { window.dispatchEvent(new Event('gamepilot:extensions-changed')); await Promise.resolve(); });
  expect(useExtensionWorkbench.getState().panels).toHaveLength(0);
});

it('routes native window panels then removes their inline dock entry', async () => {
  vi.mocked(isTauriEnv).mockReturnValue(true);
  render(<ExtensionWorkbench><div>Core workspace</div></ExtensionWorkbench>);
  await act(async () => { await Promise.resolve(); });
  act(() => useExtensionWorkbench.getState().open('e', { ...panel, location: 'window' }));
  await waitFor(() => expect(openPaneWindow).toHaveBeenCalledWith('extension', 'e', 'p'));
  await waitFor(() => expect(useExtensionWorkbench.getState().panels).toHaveLength(0));
});

it('falls back to a right dock entry when the native window cannot open', async () => {
  vi.mocked(isTauriEnv).mockReturnValue(true);
  vi.mocked(openPaneWindow).mockRejectedValue(new Error('window unavailable'));
  render(<ExtensionWorkbench><div>Core workspace</div></ExtensionWorkbench>);
  await act(async () => { await Promise.resolve(); });
  act(() => useExtensionWorkbench.getState().open('e', { ...panel, location: 'window' }));
  await waitFor(() => expect(useExtensionWorkbench.getState().panels[0]!.location).toBe('right'));
  expect(screen.queryByText('Unexpected extension frame')).not.toBeInTheDocument();
});
