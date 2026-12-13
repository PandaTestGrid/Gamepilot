import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useSegmentationPreview } from './use-segmentation-preview';
import { useSegmentationWindowClose } from './use-segmentation-window-close';
import { useSessionStore } from '@/stores/session.store';
const api = vi.hoisted(() => ({ listen: vi.fn(), close: vi.fn(), release: vi.fn(), estimate: vi.fn(), frame: vi.fn() }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ onCloseRequested: api.listen, close: api.close }) }));
vi.mock('@/lib/rpc/segmentation', () => ({ segmentationEstimate: api.estimate, segmentationRelease: api.release }));
vi.mock('../depth/depth-preview-frame', () => ({ depthPreviewFrame: api.frame }));
afterEach(() => vi.unstubAllGlobals());
function Harness() {
  const preview = useSegmentationPreview('d', true, { mode: 'semantic', conf: .25, textPrompts: [], examples: [] });
  useSegmentationWindowClose(preview.stop);
  return <button onClick={preview.toggle}>start</button>;
}
it('prevents native destruction, drains inference, releases, then closes without React unmount', async () => {
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  api.listen.mockResolvedValue(vi.fn()); api.close.mockResolvedValue(undefined); api.release.mockResolvedValue(undefined);
  api.frame.mockResolvedValue('data:image/png;base64,frame');
  let resolve: (value: unknown) => void = () => {};
  api.estimate.mockReturnValue(new Promise(done => { resolve = done; }));
  useSessionStore.setState({ ready: { d: true }, frames: {} });
  const view = render(<Harness />);
  await act(async () => {});
  fireEvent.click(screen.getByText('start'));
  await act(async () => {});
  const event = { preventDefault: vi.fn() };
  const onClose = api.listen.mock.calls[0]?.[0] as (event: { preventDefault: () => void }) => void;
  act(() => { onClose(event); });
  expect(event.preventDefault).toHaveBeenCalledOnce();
  expect(api.release).not.toHaveBeenCalled(); expect(api.close).not.toHaveBeenCalled();
  await act(async () => { resolve({ targetId: 'd', width: 2, height: 2, maskImage: 'mask' }); await Promise.resolve(); });
  expect(api.release).toHaveBeenCalledOnce(); expect(api.close).toHaveBeenCalledOnce();
  expect(api.release.mock.invocationCallOrder[0] ?? Infinity).toBeLessThan(api.close.mock.invocationCallOrder[0] ?? -Infinity);
  view.unmount();
});
