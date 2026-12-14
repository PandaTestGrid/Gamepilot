import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { ExtensionManagerPane } from './ExtensionManagerPane';
import { listExtensions, installExtension, enableExtension, removeExtension, rollbackExtension, getExtensionRegistry, installRegistryExtension } from '@/lib/rpc/extensions';
import { onEngineNotification, type EngineNotification } from '@/lib/rpc/transport';
import { pickFileResult } from '@/lib/window/native-dialog';
import { useExtensionWorkbench } from './extension-workbench.store';
import { useNativeFileDrop } from '@/lib/use-native-file-drop';
vi.mock('@/lib/rpc/extensions', () => ({ listExtensions: vi.fn(), installExtension: vi.fn(), enableExtension: vi.fn(), removeExtension: vi.fn(), rollbackExtension: vi.fn(), getExtensionRegistry: vi.fn(), installRegistryExtension: vi.fn() }));
vi.mock('@/lib/rpc/transport', () => ({ onEngineNotification: vi.fn() }));
vi.mock('@/lib/window/native-dialog', () => ({ pickFileResult: vi.fn() }));
vi.mock('@/lib/use-native-file-drop', () => ({ useNativeFileDrop: vi.fn() }));
const panel = { id: 'p', title: 'Tool', entry: 'index.html', location: 'right' as const };
const extension = { id: 'test.model', name: 'Test', version: '1.2', enabled: true, installed: true, panels: [panel], commands: [], permissions: ['model.infer'] };
let notify: (event: EngineNotification) => void;
beforeEach(() => {
  vi.clearAllMocks(); useExtensionWorkbench.setState({ panels: [] });
  vi.mocked(listExtensions).mockResolvedValue({ extensions: [extension], root: '' });
  vi.mocked(installExtension).mockResolvedValue({ accepted: true });
  vi.mocked(enableExtension).mockResolvedValue({}); vi.mocked(removeExtension).mockResolvedValue({ removed: true }); vi.mocked(rollbackExtension).mockResolvedValue({ id: 'test.model', version: '1.1', previousVersion: '1.2', installed: true, enabled: true });
  vi.mocked(onEngineNotification).mockImplementation(handler => { notify = handler; return Promise.resolve(vi.fn()); });
  vi.mocked(pickFileResult).mockResolvedValue({ kind: 'picked', path: '/tool.zip' });
});
it('offers a registry update for an older installed version', async () => {
  vi.mocked(getExtensionRegistry).mockResolvedValue({ schemaVersion: 1, extensions: [{
    id: 'test.model', name: 'Test', version: '1.3', apiVersion: 1, platforms: ['macos-arm64'],
    permissions: ['model.infer'], download: 'https://github.com/PandaTestGrid/gamepilot-extensions/releases/download/v1.3/test.zip',
    sha256: 'a'.repeat(64), size: 1,
  }] });
  render(<ExtensionManagerPane />); await screen.findByText('Test');
  expect(await screen.findByText('可更新 1.3')).toBeInTheDocument();
  expect(screen.getByText('扩展仓库').textContent).toContain('1');
  expect(screen.getByText('仓库中的扩展已安装，可在下方检查更新')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '更新' }));
  await waitFor(() => expect(installRegistryExtension).toHaveBeenCalledWith('test.model'));
});
it('hides registry extensions for other platforms', async () => {
  vi.mocked(getExtensionRegistry).mockResolvedValue({ schemaVersion: 1, platform: 'macos-arm64', extensions: [
    { id: 'other', name: 'Other', version: '1.0', apiVersion: 1, platforms: ['windows-x64'], permissions: [], download: 'https://github.com/PandaTestGrid/gamepilot-extensions/releases/download/v1.0/other.zip', sha256: 'b'.repeat(64), size: 1 },
    { id: 'local', name: 'Local', version: '1.0', apiVersion: 1, platforms: ['macos-arm64'], permissions: [], download: 'https://github.com/PandaTestGrid/gamepilot-extensions/releases/download/v1.0/local.zip', sha256: 'c'.repeat(64), size: 1 },
  ] });
  render(<ExtensionManagerPane />); await screen.findByText('Test');
  expect(await screen.findByText('Local')).toBeInTheDocument();
  expect(screen.queryByText('Other')).not.toBeInTheDocument();
  expect(screen.getByText('扩展仓库').textContent).toContain('1');
});

it('explains a stale engine when the install rejects new permissions', async () => {
  render(<ExtensionManagerPane />); await screen.findByText('Test');
  fireEvent.click(screen.getByRole('button', { name: '安装 ZIP…' }));
  await screen.findByText('扩展可运行本地代码，仅安装可信来源');
  fireEvent.click(screen.getByRole('button', { name: '确认安装' }));
  act(() => notify({ method: 'extension.progress', params: { state: 'error', stage: '验证', progress: 0, error: 'Invalid extension permissions' } }));
  expect(screen.getByRole('alert')).toHaveTextContent('重启引擎');
});

it('accepts a ZIP dropped into the manager and still requires the trust confirmation', async () => {
  render(<ExtensionManagerPane />); await screen.findByText('Test');
  const calls = vi.mocked(useNativeFileDrop).mock.calls;
  const handlers = calls[calls.length - 1]![1];
  act(() => handlers.onDrop(['/dragged/happyperf.zip']));
  expect(await screen.findByText('/dragged/happyperf.zip')).toBeInTheDocument();
  expect(installExtension).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '确认安装' }));
  await waitFor(() => expect(installExtension).toHaveBeenCalledWith('/dragged/happyperf.zip'));
});

it('shows installed metadata, filters name/id and keeps manager separate from tool panels', async () => {
  render(<ExtensionManagerPane />); await screen.findByText('Test');
  expect(screen.getByText('1.2')).toBeInTheDocument(); expect(screen.getByText('test.model')).toBeInTheDocument();
  expect(screen.getByText('已安装').textContent).toContain('1');
  expect(useExtensionWorkbench.getState().panels).toHaveLength(0);
  expect(screen.getByRole('textbox', { name: '搜索扩展' })).toHaveClass('gp-input');
  fireEvent.change(screen.getByRole('textbox', { name: '搜索扩展' }), { target: { value: 'MODEL' } });
  expect(screen.getByText('Test')).toBeInTheDocument();
  fireEvent.change(screen.getByRole('textbox', { name: '搜索扩展' }), { target: { value: 'missing' } });
  expect(screen.queryByText('Test')).not.toBeInTheDocument();
  expect(screen.queryByText('推荐')).not.toBeInTheDocument();
});
it('trust-confirms installation and preserves async progress and error feedback', async () => {
  render(<ExtensionManagerPane />); await screen.findByText('Test');
  fireEvent.click(screen.getByRole('button', { name: '安装 ZIP…' }));
  await screen.findByText('扩展可运行本地代码，仅安装可信来源');
  expect(installExtension).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '确认安装' }));
  await waitFor(() => expect(installExtension).toHaveBeenCalledWith('/tool.zip'));
  act(() => notify({ method: 'extension.progress', params: { state: 'installing', stage: '验证', progress: 50 } }));
  expect(screen.getByRole('status')).toHaveTextContent('验证 · 50%');
  expect(screen.getByRole('button', { name: '安装 ZIP…' })).toBeDisabled();
  act(() => notify({ method: 'extension.progress', params: { state: 'error', stage: '验证', progress: 0, error: '无效扩展' } }));
  expect(screen.getByRole('alert')).toHaveTextContent('无效扩展');
});
it('opens tools only when enabled and confirms destructive management actions', async () => {
  render(<ExtensionManagerPane />); await screen.findByText('Test');
  fireEvent.click(screen.getByRole('button', { name: '打开 Tool' }));
  expect(useExtensionWorkbench.getState().panels).toHaveLength(1);
  fireEvent.click(screen.getByLabelText('管理 Test'));
  vi.mocked(listExtensions).mockResolvedValue({ root: '', extensions: [{ ...extension, enabled: false }] });
  fireEvent.click(screen.getByRole('button', { name: '禁用' }));
  await waitFor(() => expect(enableExtension).toHaveBeenCalledWith('test.model', false));
  await waitFor(() => expect(useExtensionWorkbench.getState().panels).toHaveLength(0));
  await waitFor(() => expect(screen.getByRole('button', { name: '打开 Tool' })).toBeDisabled());
  fireEvent.click(screen.getByRole('button', { name: '卸载' }));
  expect(removeExtension).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '确认卸载' }));
  await waitFor(() => expect(removeExtension).toHaveBeenCalledWith('test.model'));
});
it('keeps malformed backend list responses from crashing the manager', async () => {
  vi.mocked(listExtensions).mockResolvedValue({} as Awaited<ReturnType<typeof listExtensions>>);
  render(<ExtensionManagerPane />);
  await waitFor(() => expect(listExtensions).toHaveBeenCalled());
  expect(screen.getByText('已安装').textContent).toContain('0');
  expect(screen.queryByRole('list', { name: '已安装扩展' })).not.toBeInTheDocument();
});
it('ignores an older list response after a newer refresh completes', async () => {
  let resolveOld!: (result: Awaited<ReturnType<typeof listExtensions>>) => void;
  vi.mocked(listExtensions).mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }));
  render(<ExtensionManagerPane />);
  vi.mocked(listExtensions).mockResolvedValue({ root: '', extensions: [{ ...extension, name: 'New', enabled: false }] });
  fireEvent.click(screen.getByRole('button', { name: '刷新扩展' }));
  await screen.findByText('New');
  await act(async () => { resolveOld({ root: '', extensions: [extension] }); await Promise.resolve(); });
  expect(screen.getByText('New')).toBeInTheDocument();
  expect(screen.queryByText('Test')).not.toBeInTheDocument();
});
it('falls back to manual ZIP path and does not emit list-refresh mutation events', async () => {
  vi.mocked(pickFileResult).mockResolvedValue({ kind: 'unavailable', reason: '原生对话框不可用' });
  const changed = vi.fn(); window.addEventListener('gamepilot:extensions-changed', changed);
  const view = render(<ExtensionManagerPane />); await screen.findByText('Test');
  fireEvent.click(screen.getByRole('button', { name: '刷新扩展' }));
  await waitFor(() => expect(listExtensions).toHaveBeenCalledTimes(2));
  expect(changed).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '安装 ZIP…' }));
  const input = await screen.findByRole('textbox', { name: '扩展 ZIP 路径' });
  expect(input).toHaveClass('gp-input');
  fireEvent.change(input, { target: { value: 'C:\\tool.zip' } });
  fireEvent.click(screen.getByRole('button', { name: '安装 ZIP…' }));
  await screen.findByRole('button', { name: '确认安装' });
  expect(within(screen.getByTestId('extension-manager')).getByText('C:\\tool.zip')).toBeInTheDocument();
  expect(installExtension).not.toHaveBeenCalled();
  view.unmount(); window.removeEventListener('gamepilot:extensions-changed', changed);
});

it('rolls back to the remembered previous version', async () => {
  vi.mocked(listExtensions).mockResolvedValue({ root: '', extensions: [{ ...extension, previousVersion: '1.1' }] });
  render(<ExtensionManagerPane />); await screen.findByText('Test');
  fireEvent.click(screen.getByLabelText('管理 Test'));
  fireEvent.click(screen.getByRole('button', { name: '回滚到 1.1' }));
  await waitFor(() => expect(rollbackExtension).toHaveBeenCalledWith('test.model'));
});
