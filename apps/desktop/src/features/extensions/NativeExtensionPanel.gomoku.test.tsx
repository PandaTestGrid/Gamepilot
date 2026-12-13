import { render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { NativeExtensionPanel } from './NativeExtensionPanel';
import { createHostExtensionSdk } from './host-extension-sdk';
import type { ExtensionPanelPayload } from '@/lib/rpc/extensions';

vi.mock('./host-extension-sdk', () => ({ createHostExtensionSdk: vi.fn() }));
vi.mock('../gomoku-extension/GomokuApp', () => ({
  GomokuApp: () => <section aria-label="原生五子棋">平台面板</section>,
}));

const dispose = vi.fn();
const payload: ExtensionPanelPayload = {
  renderer: 'host',
  html: '',
  panel: { id: 'board', title: '五子棋', view: 'gomoku.assistant.v1', location: 'right' },
  extension: { id: 'gomoku', name: '五子棋辅助', version: '1.0.0' },
  permissions: ['model.infer', 'storage', 'vision.read', 'device.input'],
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(createHostExtensionSdk).mockReturnValue({
    sdk: { context: { device: null }, invoke: vi.fn(), onContextChanged: vi.fn() },
    dispose,
  });
});

it('挂载五子棋宿主面板，使用受限的 sdk', async () => {
  const view = render(<NativeExtensionPanel extensionId="gomoku" panelId="board" payload={payload} />);
  await screen.findByLabelText('原生五子棋');
  expect(createHostExtensionSdk).toHaveBeenCalledWith('gomoku', payload.permissions);
  expect(view.container.querySelector('iframe')).toBeNull();
  view.unmount();
  expect(dispose).toHaveBeenCalledOnce();
});

it('缺少权限或扩展 id 对不上时拒绝挂载', () => {
  for (const bad of [
    { ...payload, permissions: ['storage'] },
    { ...payload, extension: { ...payload.extension, id: 'other' } },
  ]) {
    const view = render(<NativeExtensionPanel extensionId="gomoku" panelId="board" payload={bad} />);
    expect(screen.getByRole('alert')).toHaveTextContent('不支持的宿主扩展面板');
    view.unmount();
  }
});
