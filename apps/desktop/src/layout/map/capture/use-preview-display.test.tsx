import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { usePreviewDisplay } from './use-preview-display';

function Preview({ image, placed, done }: { image: string; placed: number; done: (id: string, placed: number) => void }) {
  const display = usePreviewDisplay(image, 'scan', placed, done);
  return <img {...display} src={image} alt="preview" />;
}

afterEach(() => vi.unstubAllGlobals());

it('waits for image load and paint opportunities, cancelling stale receipts', () => {
  let next = 0;
  const callbacks = new Map<number, FrameRequestCallback>();
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { callbacks.set(++next, cb); return next; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => callbacks.delete(id));
  const paint = () => act(() => {
    const pending = [...callbacks.values()];
    callbacks.clear();
    pending.forEach((cb) => cb(0));
  });
  const done = vi.fn();
  const { rerender, unmount } = render(<Preview image="first" placed={1} done={done} />);
  const image = screen.getByAltText('preview');
  Object.defineProperties(image, { complete: { value: true }, naturalWidth: { value: 100 } });
  expect(done).not.toHaveBeenCalled();
  fireEvent.load(image);
  paint();
  expect(done).not.toHaveBeenCalled();
  paint();
  expect(done).toHaveBeenLastCalledWith('scan', 1);
  rerender(<Preview image="second" placed={2} done={done} />);
  fireEvent.load(image);
  paint();
  unmount();
  paint();
  expect(done).toHaveBeenCalledTimes(1);
});
