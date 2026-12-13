import { render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { NativeExtensionPanel } from './NativeExtensionPanel';
import { createHostExtensionSdk } from './host-extension-sdk';
import type { ExtensionPanelPayload } from '@/lib/rpc/extensions';

vi.mock('./host-extension-sdk', () => ({ createHostExtensionSdk: vi.fn() }));
vi.mock('../go-extension/GoApp', () => ({
  GoApp: () => <section aria-label="原生围棋">平台面板</section>,
}));

const dispose = vi.fn();
const payload: ExtensionPanelPayload = {
  renderer: 'host',
  html: '',
  panel: { id: 'board', title: '围棋', view: 'go.assistant.v1', location: 'right' },
  extension: { id: 'go', name: '围棋辅助', version: '1.0.0' },
  permissions: ['model.infer', 'storage', 'vision.read', 'device.input'],
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(createHostExtensionSdk).mockReturnValue({
    sdk: { context: { device: null }, invoke: vi.fn(), onContextChanged: vi.fn() },
    dispose,
  });
});

it('挂载围棋宿主面板，使用受限的 sdk', async () => {
  const view = render(<NativeExtensionPanel extensionId="go" panelId="board" payload={payload} />);
  await screen.findByLabelText('原生围棋');
  expect(createHostExtensionSdk).toHaveBeenCalledWith('go', payload.permissions);
  expect(view.container.querySelector('iframe')).toBeNull();
  view.unmount();
  expect(dispose).toHaveBeenCalledOnce();
});

it('缺少权限或扩展 id 对不上时拒绝挂载', () => {
  for (const bad of [
    { ...payload, permissions: ['storage'] },
    { ...payload, extension: { ...payload.extension, id: 'other' } },
  ]) {
    const view = render(<NativeExtensionPanel extensionId="go" panelId="board" payload={bad} />);
    expect(screen.getByRole('alert')).toHaveTextContent('不支持的宿主扩展面板');
    view.unmount();
  }
});
