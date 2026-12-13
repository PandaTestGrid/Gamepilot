import { act, render, screen, waitFor } from '@testing-library/react';
import { useRef } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { useNativeFileDrop, type NativeFileDropHandlers } from './use-native-file-drop';

type Payload = { type: string; paths?: readonly string[]; position?: { x: number; y: number } };
const native = vi.hoisted(() => ({ listen: vi.fn(), stop: vi.fn() }));
vi.mock('@tauri-apps/api/webview', () => ({
  getCurrentWebview: () => ({ onDragDropEvent: native.listen }),
}));

function Harness({ handlers }: { handlers: NativeFileDropHandlers }) {
  const target = useRef<HTMLDivElement>(null);
  useNativeFileDrop(target, handlers);
  return (
    <div ref={target}>
      <span data-testid="drop-child" />
    </div>
  );
}

const handlers = { onEnter: vi.fn(), onLeave: vi.fn(), onDrop: vi.fn() };
let hitTest: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  native.listen.mockResolvedValue(native.stop);
  hitTest = vi.fn((): Element | null => screen.getByTestId<HTMLElement>('drop-child'));
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: hitTest });
});

async function mount() {
  const view = render(<Harness handlers={handlers} />);
  await waitFor(() => expect(native.listen).toHaveBeenCalledOnce());
  const listener = native.listen.mock.calls[0]![0] as (event: { payload: Payload }) => void;
  return {
    view,
    emit: (payload: Payload): void => {
      act(() => {
        listener({ payload });
      });
    },
  };
}

it('accepts drops inside the target and forwards every dropped path', async () => {
  const { emit } = await mount();
  emit({ type: 'enter', position: { x: 20, y: 40 } });
  expect(handlers.onEnter).toHaveBeenCalledOnce();
  emit({ type: 'drop', paths: ['/tmp/a.zip', '/tmp/b.txt'], position: { x: 20, y: 40 } });
  expect(handlers.onDrop).toHaveBeenCalledWith(['/tmp/a.zip', '/tmp/b.txt']);
});

it('ignores drops outside the target and leaves the hint', async () => {
  const { emit } = await mount();
  hitTest.mockReturnValue(null);
  emit({ type: 'enter', position: { x: 20, y: 40 } });
  expect(handlers.onEnter).not.toHaveBeenCalled();
  expect(handlers.onLeave).toHaveBeenCalledOnce();
  emit({ type: 'drop', paths: ['/tmp/a.zip'], position: { x: 20, y: 40 } });
  expect(handlers.onDrop).not.toHaveBeenCalled();
});

it('converts native physical pixels to DOM coordinates on scaled displays', async () => {
  vi.stubGlobal('devicePixelRatio', 2);
  const { emit } = await mount();
  emit({ type: 'drop', paths: ['/tmp/a.zip'], position: { x: 200, y: 100 } });
  expect(hitTest).toHaveBeenCalledWith(100, 50);
  expect(handlers.onDrop).toHaveBeenCalledOnce();
  vi.unstubAllGlobals();
});

it('clears on native leave and unsubscribes on unmount', async () => {
  const { view, emit } = await mount();
  emit({ type: 'leave' });
  expect(handlers.onLeave).toHaveBeenCalledOnce();
  view.unmount();
  expect(native.stop).toHaveBeenCalledOnce();
});
