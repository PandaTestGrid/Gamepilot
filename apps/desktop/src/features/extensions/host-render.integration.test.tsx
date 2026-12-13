import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ExtensionPanelHost } from './ExtensionPanelHost';
import { callExtension, loadExtensionPanel } from '@/lib/rpc/extensions';
vi.mock('@/lib/rpc/extensions', () => ({
  callExtension: vi.fn(),
  listExtensions: vi.fn(),
  loadExtensionPanel: vi.fn(),
}));
afterEach(cleanup);
it('renders the real installed host view in the same document with no iframe or extension scripts', async () => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.mocked(loadExtensionPanel).mockResolvedValue({
    renderer: 'host',
    html: '',
    panel: { id: 'table', title: '斗地主', view: 'douzero.assistant.v1', location: 'right' },
    extension: { id: 'douzero', name: '斗地主辅助', version: '1.4.0' },
    permissions: ['storage', 'vision.read', 'model.infer'],
  });
  vi.mocked(callExtension).mockImplementation((_id, method) =>
    Promise.resolve(method === 'storage.get' ? { value: null } : {}),
  );
  const view = render(<ExtensionPanelHost extensionId="douzero" panelId="table" />);
  await waitFor(() => expect(callExtension).toHaveBeenCalledWith('douzero', 'storage.get', {}));
  expect(view.container.querySelector('iframe')).toBeNull();
  expect(view.container.querySelector('script')).toBeNull();
  expect(screen.getByRole('button', { name: '校准' }).ownerDocument).toBe(document);
  expect(screen.getByRole('button', { name: '校准' })).toHaveClass('gp-button');
  expect(view.container.querySelector('[data-extension-renderer="host"]')).toHaveAttribute(
    'data-extension-version',
    '1.4.0',
  );
  expect(
    vi
      .mocked(callExtension)
      .mock.calls.every(([id, method]) => id === 'douzero' && ['storage.get', 'vision.models'].includes(method)),
  ).toBe(true);
  vi.restoreAllMocks();
});
