import { render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { NativeExtensionPanel } from './NativeExtensionPanel';
import { createHostExtensionSdk } from './host-extension-sdk';
import type { ExtensionPanelPayload } from '@/lib/rpc/extensions';

vi.mock('./host-extension-sdk', () => ({ createHostExtensionSdk: vi.fn() }));
vi.mock('../perfdeck-extension/PerfDeckPanel', () => ({
  PerfDeckPanel: () => <section aria-label="性能测试面板">平台面板</section>,
}));

const dispose = vi.fn();
const payload: ExtensionPanelPayload = {
  renderer: 'host',
  html: '',
  panel: { id: 'perf', title: '性能测试', view: 'perfdeck.perf.v1', location: 'center' },
  extension: { id: 'perfdeck', name: 'HappyPerf 性能测试', version: '1.0.0' },
  permissions: ['perf.read', 'perf.control'],
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(createHostExtensionSdk).mockReturnValue({
    sdk: { context: { device: null }, invoke: vi.fn(), onContextChanged: vi.fn() },
    dispose,
  });
});

it('mounts the happyperf host view with its scoped sdk', async () => {
  const view = render(<NativeExtensionPanel extensionId="perfdeck" panelId="perf" payload={payload} />);
  await screen.findByLabelText('性能测试面板');
  expect(createHostExtensionSdk).toHaveBeenCalledWith('perfdeck', payload.permissions);
  expect(view.container.querySelector('iframe')).toBeNull();
  expect(view.container.querySelector('[data-extension-renderer="host"]')).toHaveAttribute(
    'data-extension-version',
    '1.0.0',
  );
  view.unmount();
  expect(dispose).toHaveBeenCalledOnce();
});

it('rejects the view when a perf permission is missing', () => {
  const view = render(
    <NativeExtensionPanel
      extensionId="perfdeck"
      panelId="perf"
      payload={{ ...payload, permissions: ['perf.read'] }}
    />,
  );
  expect(screen.getByRole('alert')).toHaveTextContent('不支持的宿主扩展面板');
  view.unmount();
  expect(createHostExtensionSdk).not.toHaveBeenCalled();
});
