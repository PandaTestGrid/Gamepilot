import { act, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { NativeExtensionPanel } from './NativeExtensionPanel';
import { createHostExtensionSdk } from './host-extension-sdk';
import type { ExtensionPanelPayload } from '@/lib/rpc/extensions';
vi.mock('./host-extension-sdk', () => ({ createHostExtensionSdk: vi.fn() }));
vi.mock('../douzero-extension/DouzeroApp', () => ({
  DouzeroApp: () => <section aria-label="原生斗地主">平台面板</section>,
}));
const dispose = vi.fn();
const payload: ExtensionPanelPayload = {
  renderer: 'host',
  html: '<script>throw Error("must not execute")</script>',
  panel: { id: 'table', title: '斗地主', view: 'douzero.assistant.v1', location: 'right' },
  extension: { id: 'douzero', name: '斗地主辅助', version: '1.3.0' },
  permissions: ['storage', 'vision.read', 'model.infer'],
};
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(createHostExtensionSdk).mockReturnValue({
    sdk: { context: { device: null }, invoke: vi.fn(), onContextChanged: vi.fn() },
    dispose,
  });
});
it('mounts a reviewed host view without an iframe or extension HTML and disposes its bridge', async () => {
  const view = render(<NativeExtensionPanel extensionId="douzero" panelId="table" payload={payload} />);
  await screen.findByLabelText('原生斗地主');
  expect(view.container.querySelector('iframe')).toBeNull();
  expect(view.container.querySelector('script')).toBeNull();
  expect(view.container.querySelector('[data-extension-renderer="host"]')).toHaveAttribute(
    'data-extension-version',
    '1.3.0',
  );
  expect(createHostExtensionSdk).toHaveBeenCalledWith('douzero', payload.permissions);
  view.unmount();
  expect(dispose).toHaveBeenCalledOnce();
});
it('denies unknown/mixed descriptors, cross-extension identity and missing permissions', () => {
  for (const bad of [
    { ...payload, panel: { ...payload.panel, entry: 'bad.html' } },
    { ...payload, permissions: ['storage'] },
    { ...payload, extension: { ...payload.extension, id: 'other' } },
  ]) {
    const view = render(<NativeExtensionPanel extensionId="douzero" panelId="table" payload={bad} />);
    expect(screen.getByRole('alert')).toHaveTextContent('不支持的宿主扩展面板');
    view.unmount();
  }
  expect(createHostExtensionSdk).not.toHaveBeenCalled();
});
it('recreates scoped services when the installed payload is replaced', async () => {
  const view = render(<NativeExtensionPanel extensionId="douzero" panelId="table" payload={payload} />);
  await screen.findByLabelText('原生斗地主');
  act(() =>
    view.rerender(
      <NativeExtensionPanel
        extensionId="douzero"
        panelId="table"
        payload={{ ...payload, extension: { ...payload.extension, version: '1.3.1' } }}
      />,
    ),
  );
  await waitFor(() => expect(createHostExtensionSdk).toHaveBeenCalledTimes(2));
  expect(dispose).toHaveBeenCalledOnce();
  view.unmount();
});
