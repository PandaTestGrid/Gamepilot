import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DouzeroApp } from './DouzeroApp';
import { ScreenshotCanvas } from './ScreenshotCanvas';
import type { ExtensionSdk, Settings } from './sdk';
const decode = vi.fn();
beforeEach(() => {
  decode.mockClear();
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
      constructor() {
        decode();
      }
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
async function loaded() {
  await act(async () => {
    await Promise.resolve();
  });
  return screen.getByLabelText('游戏截图及识别区域');
}
function drag(element: HTMLElement, start: number[], end: number[]) {
  fireEvent.pointerDown(element, { clientX: start[0], clientY: start[1] });
  fireEvent.pointerMove(element, { clientX: end[0], clientY: end[1] });
  fireEvent.pointerUp(element, { clientX: end[0], clientY: end[1] });
}
it('finishes one new ROI in selection mode and moves that ROI on the next gesture', async () => {
  const invoke = vi.fn((method: string) =>
    Promise.resolve(
      method === 'storage.get'
        ? { value: null }
        : method === 'vision.capture'
          ? { frameId: 'one', imageBase64: 'abc', width: 200, height: 100 }
          : {},
    ),
  );
  const sdk: ExtensionSdk = {
    context: { device: { id: 'host', name: 'Host' } },
    invoke,
    onContextChanged: () => () => {},
  };
  render(<DouzeroApp sdk={sdk} />);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('storage.get'));
  fireEvent.click(screen.getByRole('button', { name: '校准' }));
  await waitFor(() => expect(screen.getByRole('button', { name: '新建区域' })).toBeEnabled());
  await loaded();
  fireEvent.click(screen.getByRole('button', { name: '新建区域' }));
  drag(await loaded(), [20, 10], [100, 60]);
  await waitFor(() =>
    expect(screen.getByRole('button', { name: '选择' })).toHaveAttribute('aria-pressed', 'true'),
  );
  expect(screen.getByRole('button', { name: '新建区域' })).toHaveAttribute('aria-pressed', 'false');
  drag(await loaded(), [60, 35], [80, 45]);
  await waitFor(() => expect(invoke.mock.calls.filter((call) => call[0] === 'storage.set')).toHaveLength(2));
  drag(await loaded(), [120, 70], [150, 90]);
  await waitFor(() => expect(invoke.mock.calls.filter((call) => call[0] === 'storage.set')).toHaveLength(3));
  const last = invoke.mock.calls.filter((call) => call[0] === 'storage.set').at(-1) as unknown as [
    string,
    { value: { assistant: { regions: { hand: { x: number; y: number; width: number; height: number } } } } },
  ];
  expect(last[1].value.assistant.regions.hand.x).toBeCloseTo(0.2);
  expect(last[1].value.assistant.regions.hand.y).toBeCloseTo(0.2);
  expect(last[1].value.assistant.regions.hand.width).toBeCloseTo(0.55);
  expect(last[1].value.assistant.regions.hand.height).toBeCloseTo(0.7);
  expect(decode).toHaveBeenCalledTimes(1);
});
it('does not reset canvas dimensions or reconnect its observer during pointer movement', async () => {
  const width = vi.spyOn(HTMLCanvasElement.prototype, 'width', 'set'),
    height = vi.spyOn(HTMLCanvasElement.prototype, 'height', 'set');
  const observe = vi.spyOn(ResizeObserver.prototype, 'observe');
  const frame = { frameId: 'one', imageBase64: 'abc', width: 200, height: 100 };
  const settings: Settings = {
    regions: { hand: { x: 0.1, y: 0.1, width: 0.4, height: 0.5 } },
  };
  const view = render(
    <ScreenshotCanvas frame={frame} settings={settings} selected="hand" onRegion={vi.fn()} />,
  );
  const element = await loaded();
  width.mockClear();
  height.mockClear();
  const observed = observe.mock.calls.length;
  fireEvent.pointerDown(element, { clientX: 60, clientY: 35 });
  fireEvent.pointerMove(element, { clientX: 65, clientY: 40 });
  fireEvent.pointerMove(element, { clientX: 70, clientY: 45 });
  fireEvent.pointerUp(element);
  expect(width).not.toHaveBeenCalled();
  expect(height).not.toHaveBeenCalled();
  expect(observe).toHaveBeenCalledTimes(observed);
  view.rerender(
    <ScreenshotCanvas
      frame={{ ...frame, frameId: 'two' }}
      settings={settings}
      selected="hand"
      onRegion={vi.fn()}
    />,
  );
  await loaded();
  expect(observe).toHaveBeenCalledTimes(observed + 1);
});
it('keeps the decoded image when only the frame wrapper or ROI settings change', async () => {
  const frame = { frameId: 'one', imageBase64: 'abc', width: 200, height: 100 };
  const settings: Settings = {
    regions: { hand: { x: 0.1, y: 0.1, width: 0.4, height: 0.5 } },
  };
  const commit = vi.fn();
  const view = render(
    <ScreenshotCanvas frame={frame} settings={settings} selected="hand" onRegion={commit} />,
  );
  await loaded();
  view.rerender(
    <ScreenshotCanvas
      frame={{ ...frame, detections: [] }}
      settings={{ ...settings, regions: { ...settings.regions } }}
      selected="hand"
      onRegion={commit}
    />,
  );
  drag(await loaded(), [60, 35], [80, 45]);
  expect(decode).toHaveBeenCalledTimes(1);
  expect(commit).toHaveBeenCalledTimes(1);
  view.rerender(
    <ScreenshotCanvas
      frame={{ ...frame, imageBase64: 'new' }}
      settings={settings}
      selected="hand"
      onRegion={commit}
    />,
  );
  await loaded();
  expect(decode).toHaveBeenCalledTimes(2);
});
