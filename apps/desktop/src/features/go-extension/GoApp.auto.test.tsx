import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { emptyBoard, indexOf, rowsFromBoard, type Cell } from './board';
import { GoApp } from './GoApp';
import type { ExtensionSdk } from './sdk';

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 520 });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 640 });
  Element.prototype.getClientRects = () => [{}] as unknown as DOMRectList;
});
afterEach(() => vi.useRealTimers());

it('开始游戏后跑一阵：识别空 19 路盘 → 分析 → 自动点下推荐落点 → 看到那颗子 → 计一步；不抛错、面板一直在', async () => {
  vi.useFakeTimers();
  const errors: unknown[] = [];
  const spy = vi.spyOn(console, 'error').mockImplementation((...args) => {
    errors.push(args);
  });
  const board: Cell[] = emptyBoard(19);
  const taps: { x: number; y: number }[] = [];
  const invoke = vi.fn((method: string, params?: Record<string, unknown>) => {
    if (method === 'storage.get') return Promise.resolve({ value: { level: 0 } });
    if (method === 'vision.capture') return Promise.resolve({ frameId: 'f1', width: 400, height: 800, imageBase64: 'AAAA' });
    if (method === 'vision.go') {
      return Promise.resolve({
        frameId: 'f1',
        width: 400,
        height: 800,
        imageBase64: 'AAAA',
        size: 19,
        board: rowsFromBoard(board),
        grid: { x0: 0.1, y0: 0.2, dx: 0.04, dy: 0.02 },
        stones: board.filter(Boolean).length,
      });
    }
    if (method === 'model.infer') {
      const input = (params as { input: { board: string[]; side: string } }).input;
      return Promise.resolve({
        size: 19,
        board: input.board,
        side: input.side,
        bestMove: { x: 3, y: 15 },
        winrate: 0.5,
        scoreLead: 0,
        visits: 8,
        timeMs: 20,
        nps: 400,
        lines: [{ multipv: 1, move: { x: 3, y: 15 }, visits: 8, winrate: 0.5, scoreLead: 0, pv: [{ x: 3, y: 15 }] }],
        engine: { name: 'KataGo', network: 'test' },
      });
    }
    if (method === 'device.tap') {
      taps.push({ x: params!.x as number, y: params!.y as number });
      // 点完就落下：下一次识别看到那颗黑子。
      board[indexOf({ x: 3, y: 15 }, 19)] = 'black';
      return Promise.resolve({ tapped: true });
    }
    return Promise.resolve({});
  });
  const sdk = {
    context: { device: { id: 'dev', name: 'Phone' } },
    invoke: invoke as unknown as ExtensionSdk['invoke'],
    onContextChanged: () => () => undefined,
  };
  render(<GoApp sdk={sdk} />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(50);
  });
  fireEvent.click(screen.getByRole('button', { name: '开始游戏' }));
  for (let i = 0; i < 15; i += 1) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
  }
  spy.mockRestore();
  expect(errors).toEqual([]);
  // 只点了一次，点在 D4 = (3, 15)：x = 0.1*400 + 3*0.04*400 = 88 → 0.22；y = 0.2*800 + 15*0.02*800 = 400 → 0.5。
  expect(taps).toHaveLength(1);
  expect(taps[0]!.x).toBeCloseTo(0.22);
  expect(taps[0]!.y).toBeCloseTo(0.5);
  expect(screen.getByRole('status')).toHaveTextContent('已下 1 步');
  expect(document.querySelectorAll('.go-stone.is-black')).toHaveLength(1);
  // 黑子落下后新落的是黑 → 轮到白方（敌方）。
  expect(screen.getByRole('radio', { name: '轮到白' })).toBeChecked();
});
