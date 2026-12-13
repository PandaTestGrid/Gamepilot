import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CompactScanImage } from './CompactScanImage';

function paintClock() {
  let next = 0;
  const callbacks = new Map<number, FrameRequestCallback>();
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    callbacks.set(++next, callback);
    return next;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => callbacks.delete(id));
  return () => act(() => {
    const pending = [...callbacks.values()];
    callbacks.clear();
    pending.forEach(callback => callback(0));
  });
}

function markDecoded(image: HTMLElement) {
  Object.defineProperties(image, {
    complete: { configurable: true, value: true },
    naturalWidth: { configurable: true, value: 320 },
  });
}

afterEach(() => vi.unstubAllGlobals());

describe('CompactScanImage', () => {
  it('receipts the visible decoded stitched preview only after two paint opportunities', () => {
    const paint = paintClock();
    const displayed = vi.fn();
    render(<CompactScanImage image="stitched.jpg" scanId="scan-1" placed={7} onDisplayed={displayed} />);
    const image = screen.getByRole('img', { name: '采集拼接预览' });
    expect(image).toBeVisible();
    expect(image).toHaveAttribute('src', 'stitched.jpg');
    expect(image).toHaveClass('max-h-full', 'max-w-full', 'object-contain');
    paint(); paint();
    expect(displayed).not.toHaveBeenCalled();
    markDecoded(image);
    fireEvent.load(image);
    expect(displayed).not.toHaveBeenCalled();
    paint();
    expect(displayed).not.toHaveBeenCalled();
    paint();
    expect(displayed).toHaveBeenCalledExactlyOnceWith('scan-1', 7);
  });

  it('does not receipt an undecoded load or a preview unmounted before the second frame', () => {
    const paint = paintClock();
    const displayed = vi.fn();
    const view = render(<CompactScanImage image="stitched.jpg" scanId="scan-1" placed={1} onDisplayed={displayed} />);
    const image = screen.getByRole('img', { name: '采集拼接预览' });
    fireEvent.load(image);
    paint(); paint();
    expect(displayed).not.toHaveBeenCalled();
    markDecoded(image);
    fireEvent.load(image);
    paint();
    view.unmount();
    paint();
    expect(displayed).not.toHaveBeenCalled();
  });

  it('does not receipt without scan metadata', () => {
    const paint = paintClock();
    const displayed = vi.fn();
    render(<CompactScanImage image="stitched.jpg" onDisplayed={displayed} />);
    const image = screen.getByRole('img', { name: '采集拼接预览' });
    markDecoded(image);
    fireEvent.load(image);
    paint(); paint();
    expect(displayed).not.toHaveBeenCalled();
  });
});
