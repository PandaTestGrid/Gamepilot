import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ScreenshotCanvas } from './ScreenshotCanvas';
import type { Box, Settings } from './sdk';
const frame = { frameId: 'one', width: 200, height: 100, imageBase64: 'abc' };
const settings: Settings = {
  regions: { hand: { x: 0.1, y: 0.1, width: 0.4, height: 0.5 } },
};
beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    top: 0,
    width: 200,
    height: 100,
    right: 200,
    bottom: 100,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
  vi.stubGlobal(
    'Image',
    class {
      naturalWidth = 200;
      naturalHeight = 100;
      onload: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onload?.());
      }
    },
  );
  vi.stubGlobal('PointerEvent', MouseEvent);
  HTMLCanvasElement.prototype.setPointerCapture = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function canvas() {
  await act(async () => {
    await Promise.resolve();
  });
  return screen.getByLabelText('游戏截图及识别区域');
}
function move(element: HTMLElement, a: number[], b: number[]) {
  fireEvent.pointerDown(element, { clientX: a[0], clientY: a[1], pointerId: 1 });
  fireEvent.pointerMove(element, { clientX: b[0], clientY: b[1], pointerId: 1 });
  fireEvent.pointerUp(element, { clientX: b[0], clientY: b[1], pointerId: 1 });
}
it('selects an existing ROI and moves the locked region rather than the dropdown kind', async () => {
  const commit = vi.fn(),
    select = vi.fn();
  render(
    <ScreenshotCanvas
      frame={frame}
      settings={settings}
      selected="bottom"
      selectedRegion={null}
      onSelectRegion={select}
      onRegion={commit}
    />,
  );
  move(await canvas(), [60, 35], [80, 45]);
  expect(select).toHaveBeenCalledWith('hand');
  const box = commit.mock.calls[0]?.[0] as { x: number; y: number };
  expect(box.x).toBeCloseTo(0.2);
  expect(box.y).toBeCloseTo(0.2);
  expect(commit.mock.calls[0]?.[1]).toBe('hand');
});
it('resizes a selected corner while keeping the opposite corner fixed', async () => {
  const commit = vi.fn();
  render(
    <ScreenshotCanvas
      frame={frame}
      settings={settings}
      selected="hand"
      selectedRegion="hand"
      onRegion={commit}
    />,
  );
  move(await canvas(), [100, 60], [140, 80]);
  const box = commit.mock.calls[0]?.[0] as { width: number; height: number };
  expect(box.width).toBeCloseTo(0.6);
  expect(box.height).toBeCloseTo(0.7);
  expect(commit.mock.calls[0]?.[1]).toBe('hand');
});
it('does not persist a pure selection click', async () => {
  const commit = vi.fn();
  render(<ScreenshotCanvas frame={frame} settings={settings} selected="hand" onRegion={commit} />);
  move(await canvas(), [60, 35], [60, 35]);
  expect(commit).not.toHaveBeenCalled();
});
it('creates overlapping regions deliberately in new-region mode', async () => {
  const commit = vi.fn();
  render(
    <ScreenshotCanvas frame={frame} settings={settings} tool="region" selected="self" onRegion={commit} />,
  );
  move(await canvas(), [40, 25], [80, 45]);
  expect(commit).toHaveBeenCalledWith({ x: 0.2, y: 0.25, width: 0.2, height: 0.2 }, 'self');
});
it('clamps captured movement outside the image and clears selection on empty clicks', async () => {
  const commit = vi.fn(),
    select = vi.fn();
  render(
    <ScreenshotCanvas
      frame={frame}
      settings={settings}
      selected="hand"
      onSelectRegion={select}
      onRegion={commit}
    />,
  );
  const element = await canvas();
  move(element, [60, 35], [500, 500]);
  expect(commit).toHaveBeenCalledWith({ x: 0.6, y: 0.5, width: 0.4, height: 0.5 }, 'hand');
  fireEvent.pointerDown(element, { clientX: 190, clientY: 90 });
  expect(select).toHaveBeenLastCalledWith(null);
});
it.each(['frame', 'tool'] as const)('rejects pending movement after %s changes', async (change) => {
  const commit = vi.fn();
  const view = render(
    <ScreenshotCanvas frame={frame} settings={settings} selected="hand" onRegion={commit} />,
  );
  const element = await canvas();
  fireEvent.pointerDown(element, { clientX: 60, clientY: 35 });
  fireEvent.pointerMove(element, { clientX: 80, clientY: 45 });
  view.rerender(
    <ScreenshotCanvas
      frame={change === 'frame' ? { ...frame, frameId: 'two' } : frame}
      settings={settings}
      selected="hand"
      tool={change === 'tool' ? 'region' : 'view'}
      onRegion={commit}
    />,
  );
  fireEvent.pointerUp(await canvas());
  expect(commit).not.toHaveBeenCalled();
});
it.each([1, 2])(
  'maps bordered, letterboxed CSS pixels at DPR %s and uses the release point',
  async (ratio) => {
    vi.stubGlobal('devicePixelRatio', ratio);
    vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 100,
      top: 50,
      width: 402,
      height: 402,
      right: 502,
      bottom: 452,
      x: 100,
      y: 50,
      toJSON: () => ({}),
    });
    const commit = vi.fn();
    render(
      <>
        <style>{'canvas { border: 1px solid black; object-fit: contain; }'}</style>
        <ScreenshotCanvas frame={frame} settings={settings} tool="region" selected="self" onRegion={commit} />
      </>,
    );
    const element = (await canvas()) as HTMLCanvasElement;
    expect(element.width).toBe(400 * ratio);
    expect(element.height).toBe(400 * ratio);
    // The image is 400×200 at (101,151); top/bottom bars must not start a drag.
    fireEvent.pointerDown(element, { clientX: 201, clientY: 100 });
    fireEvent.pointerUp(element, { clientX: 301, clientY: 251 });
    expect(commit).not.toHaveBeenCalled();
    fireEvent.pointerDown(element, { clientX: 201, clientY: 201, pointerId: 1 });
    // Browsers may coalesce move events: pointerup is the authoritative final position.
    fireEvent.pointerUp(element, { clientX: 301, clientY: 251, pointerId: 1 });
    expect(commit).toHaveBeenCalledTimes(1);
    const box = commit.mock.calls[0]![0] as Box;
    expect(box.x).toBeCloseTo(0.25);
    expect(box.y).toBeCloseTo(0.25);
    expect(box.width).toBeCloseTo(0.25);
    expect(box.height).toBeCloseTo(0.25);
    expect(element).toHaveStyle({ objectFit: 'fill' });
  },
);
it('cancels a pending move when Escape increments the cancellation epoch', async () => {
  const commit = vi.fn();
  const view = render(
    <ScreenshotCanvas frame={frame} settings={settings} selected="hand" cancelEpoch={0} onRegion={commit} />,
  );
  const element = await canvas();
  fireEvent.pointerDown(element, { clientX: 60, clientY: 35 });
  fireEvent.pointerMove(element, { clientX: 80, clientY: 45 });
  view.rerender(
    <ScreenshotCanvas frame={frame} settings={settings} selected="hand" cancelEpoch={1} onRegion={commit} />,
  );
  fireEvent.pointerUp(element);
  expect(commit).not.toHaveBeenCalled();
});
