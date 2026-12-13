import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ExtensionPanelHost } from './ExtensionPanelHost';
import { listExtensions, loadExtensionPanel, type ExtensionPanelPayload } from '@/lib/rpc/extensions';
vi.mock('@/lib/rpc/extensions', () => ({ listExtensions: vi.fn(), loadExtensionPanel: vi.fn() }));
vi.mock('./NativeExtensionPanel', () => ({
  NativeExtensionPanel: ({ payload }: { payload: ExtensionPanelPayload }) => (
    <div data-testid="host-view">{payload.extension.version}</div>
  ),
}));
vi.mock('./WebExtensionPanel', () => ({
  WebExtensionPanel: ({ payload }: { payload: ExtensionPanelPayload }) => (
    <div data-testid="web-view">{payload.extension.version}</div>
  ),
}));
const payload: ExtensionPanelPayload = {
  renderer: 'host',
  html: '',
  panel: { id: 'main', title: 'Tool', view: 'douzero.assistant.v1', location: 'right' },
  extension: { id: 'test', name: 'Test', version: '1' },
  permissions: [],
};
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(loadExtensionPanel).mockResolvedValue(payload);
  vi.mocked(listExtensions).mockResolvedValue({ extensions: [], root: '' });
});
afterEach(cleanup);
it('renders nothing during loading, never a transient webpage container', async () => {
  let resolve!: (value: ExtensionPanelPayload) => void;
  vi.mocked(loadExtensionPanel).mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const view = render(<ExtensionPanelHost extensionId="test" panelId="main" />);
  expect(view.container.innerHTML).toBe('');
  await act(async () => {
    resolve(payload);
    await Promise.resolve();
  });
  expect(await screen.findByTestId('host-view')).toHaveTextContent('1');
  expect(view.container.querySelector('iframe')).toBeNull();
});
it('mounts only the registered native host renderer', async () => {
  render(<ExtensionPanelHost extensionId="test" panelId="main" />);
  expect(await screen.findByTestId('host-view')).toBeInTheDocument();
  expect(loadExtensionPanel).toHaveBeenCalledWith('test', 'main');
});
it('mounts the sandboxed web renderer for a web panel', async () => {
  vi.mocked(loadExtensionPanel).mockResolvedValue({
    ...payload,
    renderer: 'web',
    html: '<html><body>plugin</body></html>',
  });
  render(<ExtensionPanelHost extensionId="test" panelId="main" />);
  expect(await screen.findByTestId('web-view')).toHaveTextContent('1');
  expect(screen.queryByTestId('host-view')).toBeNull();
});
it('rejects an unsupported panel renderer', async () => {
  vi.mocked(loadExtensionPanel).mockResolvedValue({
    ...payload,
    renderer: 'webview' as unknown as ExtensionPanelPayload['renderer'],
    html: '<script>bad()</script>',
  });
  const view = render(<ExtensionPanelHost extensionId="test" panelId="main" />);
  expect(await screen.findByRole('alert')).toHaveTextContent('不支持的面板渲染方式');
  expect(view.container.querySelector('iframe,script')).toBeNull();
  expect(screen.queryByTestId('host-view')).toBeNull();
});
it('shows load failures without mounting a renderer', async () => {
  vi.mocked(loadExtensionPanel).mockRejectedValue(Error('加载失败'));
  render(<ExtensionPanelHost extensionId="test" panelId="main" />);
  expect(await screen.findByRole('alert')).toHaveTextContent('加载失败');
});
it('ignores old panel responses after its identity changes', async () => {
  let resolve!: (value: ExtensionPanelPayload) => void;
  vi.mocked(loadExtensionPanel).mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const view = render(<ExtensionPanelHost extensionId="old" panelId="main" />);
  view.rerender(<ExtensionPanelHost extensionId="new" panelId="main" />);
  await screen.findByTestId('host-view');
  await act(async () => {
    resolve({ ...payload, extension: { ...payload.extension, version: 'stale' } });
    await Promise.resolve();
  });
  expect(screen.getByTestId('host-view')).not.toHaveTextContent('stale');
});
it('revokes a disabled or removed panel on installation changes', async () => {
  render(<ExtensionPanelHost extensionId="test" panelId="main" />);
  await screen.findByTestId('host-view');
  act(() => {
    window.dispatchEvent(new Event('gamepilot:extensions-changed'));
  });
  expect(screen.queryByTestId('host-view')).toBeNull();
  expect(await screen.findByRole('alert')).toHaveTextContent('扩展已禁用或卸载');
});
it('reloads an enabled panel on cross-window revision changes', async () => {
  vi.mocked(listExtensions).mockResolvedValue({
    extensions: [{ id: 'test', enabled: true, installed: true }] as Awaited<
      ReturnType<typeof listExtensions>
    >['extensions'],
    root: '',
  });
  render(<ExtensionPanelHost extensionId="test" panelId="main" />);
  await screen.findByTestId('host-view');
  vi.mocked(loadExtensionPanel).mockResolvedValue({
    ...payload,
    extension: { ...payload.extension, version: '2' },
  });
  act(() => {
    window.dispatchEvent(new StorageEvent('storage', { key: 'gamepilot:extensions-revision' }));
  });
  await waitFor(() => expect(screen.getByTestId('host-view')).toHaveTextContent('2'));
});
it('removes observers on unmount and ignores unresolved payloads', async () => {
  let resolve!: (value: ExtensionPanelPayload) => void;
  vi.mocked(loadExtensionPanel).mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const view = render(<ExtensionPanelHost extensionId="test" panelId="main" />);
  view.unmount();
  await act(async () => {
    resolve(payload);
    await Promise.resolve();
  });
  act(() => {
    window.dispatchEvent(new Event('gamepilot:extensions-changed'));
  });
  expect(listExtensions).not.toHaveBeenCalled();
});
