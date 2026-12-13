import { render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { NativeExtensionPanel } from './NativeExtensionPanel';
import { createHostExtensionSdk } from './host-extension-sdk';
import type { ExtensionPanel, ExtensionPanelPayload } from '@/lib/rpc/extensions';

vi.mock('./host-extension-sdk', () => ({ createHostExtensionSdk: vi.fn() }));
vi.mock('../pikafish-extension/PikafishApp', () => ({
  PikafishApp: () => <section aria-label="原生象棋">平台面板</section>,
}));

const dispose = vi.fn();
const payload: ExtensionPanelPayload = {
  renderer: 'host',
  html: '',
  panel: { id: 'board', title: '中国象棋', view: 'pikafish.assistant.v1', location: 'right' },
  extension: { id: 'pikafish', name: '中国象棋辅助', version: '1.0.0' },
  permissions: ['model.infer', 'storage'],
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(createHostExtensionSdk).mockReturnValue({
    sdk: { context: { device: null }, invoke: vi.fn(), onContextChanged: vi.fn() },
    dispose,
  });
});

it('mounts the pikafish host view with its scoped sdk', async () => {
  const view = render(<NativeExtensionPanel extensionId="pikafish" panelId="board" payload={payload} />);
  await screen.findByLabelText('原生象棋');
  expect(createHostExtensionSdk).toHaveBeenCalledWith('pikafish', payload.permissions);
  expect(view.container.querySelector('iframe')).toBeNull();
  expect(view.container.querySelector('[data-extension-renderer="host"]')).toHaveAttribute(
    'data-extension-version',
    '1.0.0',
  );
  view.unmount();
  expect(dispose).toHaveBeenCalledOnce();
});

it('denies unknown views, missing permissions and cross-extension identity', () => {
  for (const bad of [
    {
      ...payload,
      panel: { ...payload.panel, view: 'custom.javascript.v1' } as unknown as ExtensionPanel,
    },
    { ...payload, permissions: ['storage'] },
    { ...payload, extension: { ...payload.extension, id: 'other' } },
  ]) {
    const view = render(<NativeExtensionPanel extensionId="pikafish" panelId="board" payload={bad} />);
    expect(screen.getByRole('alert')).toHaveTextContent('不支持的宿主扩展面板');
    view.unmount();
  }
  expect(createHostExtensionSdk).not.toHaveBeenCalled();
});
