import { act, render, screen, waitFor } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useWorkspaceDrop, type WorkspaceDropHandlers } from './use-workspace-drop';

type Payload = { type: string; paths?: readonly string[]; position?: { x: number; y: number } };
const native = vi.hoisted(() => ({ listen: vi.fn(), stop: vi.fn() }));
vi.mock('@tauri-apps/api/webview', () => ({
  getCurrentWebview: () => ({ onDragDropEvent: native.listen }),
}));
function Harness({ handlers }: { handlers: WorkspaceDropHandlers }) {
  const target = useRef<HTMLDivElement>(null);
  useWorkspaceDrop(target, handlers);
  return <><div ref={target}><span data-testid="workspace-child" /></div><div data-screen-device="phone" data-testid="android-screen" /></>;
}
const handlers = { onEnter: vi.fn(), onLeave: vi.fn(), onDrop: vi.fn() };
let hitTest: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.clearAllMocks();
  native.listen.mockResolvedValue(native.stop);
  hitTest = vi.fn((): Element | null => screen.getByTestId<HTMLElement>('workspace-child'));
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: hitTest });
});
afterEach(() => { vi.unstubAllGlobals(); });
async function mount() {
  const view = render(<Harness handlers={handlers} />);
  await waitFor(() => expect(native.listen).toHaveBeenCalledOnce());
  const listener = native.listen.mock.calls[0]![0] as (event: { payload: Payload }) => void;
  return { view, emit: (payload: Payload): void => { act(() => { listener({ payload }); }); } };
}
it('only accepts drops inside the workspace panel and preserves path names without suffix guessing', async () => {
  const { emit } = await mount();
  emit({ type: 'enter', position: { x: 20, y: 40 } });
  expect(handlers.onEnter).toHaveBeenCalledOnce();
  emit({ type: 'drop', paths: ['C:\\games', 'C:\\folder.apk'], position: { x: 20, y: 40 } });
  expect(handlers.onDrop).toHaveBeenCalledWith(['C:\\games', 'C:\\folder.apk']);
});
it('APK dropped onto Android never reaches the workspace handler and leaving clears its hint', async () => {
  const { emit } = await mount();
  emit({ type: 'enter', position: { x: 20, y: 40 } });
  hitTest.mockReturnValue(screen.getByTestId('android-screen'));
  emit({ type: 'over', position: { x: 100, y: 100 } });
  expect(handlers.onLeave).toHaveBeenCalledOnce();
  emit({ type: 'drop', paths: ['C:\\download\\game.apk'], position: { x: 100, y: 100 } });
  expect(handlers.onDrop).not.toHaveBeenCalled();
  expect(handlers.onEnter).toHaveBeenCalledOnce();
});
it('converts native physical pixels to DOM coordinates on scaled displays', async () => {
  vi.stubGlobal('devicePixelRatio', 2);
  const { emit } = await mount();
  emit({ type: 'drop', paths: ['C:\\games'], position: { x: 200, y: 100 } });
  expect(hitTest).toHaveBeenCalledWith(100, 50);
  expect(handlers.onDrop).toHaveBeenCalledOnce();
});
it('rejects missing, invalid and offscreen positions instead of accepting a global drop', async () => {
  const { emit } = await mount();
  emit({ type: 'drop', paths: ['C:\\game.apk'] });
  emit({ type: 'drop', paths: ['C:\\game.apk'], position: { x: NaN, y: 20 } });
  expect(hitTest).not.toHaveBeenCalled();
  hitTest.mockReturnValue(null);
  emit({ type: 'drop', paths: ['C:\\game.apk'], position: { x: 100, y: 100 } });
  expect(handlers.onDrop).not.toHaveBeenCalled();
  expect(handlers.onLeave).toHaveBeenCalledTimes(3);
});
it('clears on native leave and unsubscribes on unmount', async () => {
  const { view, emit } = await mount();
  emit({ type: 'leave' });
  expect(handlers.onLeave).toHaveBeenCalledOnce();
  view.unmount();
  expect(native.stop).toHaveBeenCalledOnce();
});
