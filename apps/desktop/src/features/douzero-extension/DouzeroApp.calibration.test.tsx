import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DouzeroApp } from './DouzeroApp';
import type { ExtensionSdk } from './sdk';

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

function sdkWith(invoke: ReturnType<typeof vi.fn>): ExtensionSdk {
  return {
    context: { device: { id: 'host', name: 'Host' } },
    invoke,
    onContextChanged: () => () => {},
  } as ExtensionSdk;
}

function defaultInvoke(saved: unknown = null) {
  return vi.fn((method: string) =>
    Promise.resolve(
      method === 'storage.get'
        ? { value: saved }
        : method === 'vision.capture'
          ? { frameId: 'one', imageBase64: 'abc', width: 200, height: 100 }
          : {},
    ),
  );
}

async function openCalibration() {
  fireEvent.click(screen.getByRole('button', { name: '校准' }));
  await waitFor(() => expect(screen.getByRole('button', { name: '出牌键' })).toBeEnabled());
  await act(async () => {
    await Promise.resolve();
  });
  return screen.getByLabelText('游戏截图及识别区域');
}

it('默认是全息牌桌；点「校准」才出现设备画面和区域、按钮校准工具，「完成」回到牌桌', async () => {
  render(<DouzeroApp sdk={sdkWith(defaultInvoke())} />);
  expect(screen.getByLabelText('牌桌')).toBeInTheDocument();
  expect(screen.queryByLabelText('游戏截图及识别区域')).toBeNull();
  expect(screen.queryByRole('button', { name: '出牌键' })).toBeNull();
  await openCalibration();
  expect(screen.queryByLabelText('牌桌')).toBeNull();
  expect(screen.getByRole('button', { name: '不出键' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '新建区域' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '完成' }));
  expect(screen.getByLabelText('牌桌')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '出牌键' })).toBeNull();
});

it('选「出牌键」后点一下画面，把这个点（归一化）存成出牌按钮的位置；再选「不出键」同理', async () => {
  const invoke = defaultInvoke();
  render(<DouzeroApp sdk={sdkWith(invoke)} />);
  const canvas = await openCalibration();
  fireEvent.click(screen.getByRole('button', { name: '出牌键' }));
  expect(screen.getByRole('button', { name: '出牌键' })).toHaveAttribute('aria-pressed', 'true');
  fireEvent.pointerDown(canvas, { clientX: 150, clientY: 80 });
  await waitFor(() => expect(invoke.mock.calls.some(([method]) => method === 'storage.set')).toBe(true));
  const saved = () =>
    (
      invoke.mock.calls.filter(([method]) => method === 'storage.set').at(-1) as unknown as [
        string,
        { value: { assistant: { buttons: Record<string, { x: number; y: number }> } } },
      ]
    )[1].value.assistant.buttons;
  expect(saved().play!.x).toBeCloseTo(0.75);
  expect(saved().play!.y).toBeCloseTo(0.8);
  // 点完回到普通状态，再点一次画面不会再改按钮。
  expect(screen.getByRole('button', { name: '出牌键' })).toHaveAttribute('aria-pressed', 'false');
  fireEvent.click(screen.getByRole('button', { name: '不出键' }));
  fireEvent.pointerDown(canvas, { clientX: 40, clientY: 20 });
  await waitFor(() => expect(saved().pass).toBeDefined());
  expect(saved().pass!.x).toBeCloseTo(0.2);
  expect(saved().pass!.y).toBeCloseTo(0.2);
  expect(saved().play!.x).toBeCloseTo(0.75);
});

it('存档里的按钮位置启动时读出来并保留（不会被清掉）', async () => {
  const invoke = defaultInvoke({
    assistant: { regions: {}, buttons: { play: { x: 0.6, y: 0.9 } } },
  });
  render(<DouzeroApp sdk={sdkWith(invoke)} />);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('storage.get'));
  // 改一个别的设置触发存档，按钮位置必须还在。
  fireEvent.change(screen.getByRole('slider', { name: '最低置信度' }), { target: { value: '.7' } });
  await waitFor(() => expect(invoke.mock.calls.some(([method]) => method === 'storage.set')).toBe(true));
  const last = invoke.mock.calls.filter(([method]) => method === 'storage.set').at(-1) as unknown as [
    string,
    { value: { assistant: { buttons?: Record<string, { x: number; y: number }> } } },
  ];
  expect(last[1].value.assistant.buttons?.play).toEqual({ x: 0.6, y: 0.9 });
});

it('没校准出牌按钮就点「开始游戏」：不动设备，浮出明确原因', async () => {
  const invoke = defaultInvoke();
  render(<DouzeroApp sdk={sdkWith(invoke)} />);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('storage.get'));
  fireEvent.click(screen.getByRole('button', { name: '开始游戏' }));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('先校准出牌按钮');
  expect(alert).toHaveClass('douzero-toast');
  expect(invoke.mock.calls.some(([method]) => method === 'device.tap')).toBe(false);
  expect(screen.getByRole('button', { name: '开始游戏' })).toBeInTheDocument();
});
