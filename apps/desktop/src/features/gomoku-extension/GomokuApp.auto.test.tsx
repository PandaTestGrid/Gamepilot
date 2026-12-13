import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { emptyBoard, indexOf, rowsFromBoard, type Cell } from './board';
import { GomokuApp } from './GomokuApp';
import type { ExtensionSdk } from './sdk';

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 520 });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 640 });
  Element.prototype.getClientRects = () => [{}] as unknown as DOMRectList;
});
afterEach(() => vi.useRealTimers());

it('开始游戏后跑一阵：识别空棋盘 → 分析 → 自动点下推荐落点 → 看到那颗子 → 计一步；不抛错、面板一直在', async () => {
  vi.useFakeTimers();
  const errors: unknown[] = [];
  const spy = vi.spyOn(console, 'error').mockImplementation((...args) => {
    errors.push(args);
  });
  const board: Cell[] = emptyBoard();
  const taps: { x: number; y: number }[] = [];
  const invoke = vi.fn((method: string, params?: Record<string, unknown>) => {
    if (method === 'storage.get') return Promise.resolve({ value: { level: 0 } });
    if (method === 'vision.capture') return Promise.resolve({ frameId: 'f1', width: 400, height: 800, imageBase64: 'AAAA' });
    if (method === 'vision.gomoku') {
      return Promise.resolve({
        frameId: 'f1',
        width: 400,
        height: 800,
        imageBase64: 'AAAA',
        board: rowsFromBoard(board),
        grid: { x0: 0.1, y0: 0.2, dx: 0.05, dy: 0.025 },
        stones: board.filter(Boolean).length,
      });
    }
    if (method === 'model.infer') {
      const input = (params as { input: { board: string[]; side: string } }).input;
      return Promise.resolve({
        board: input.board,
        side: input.side,
        bestMove: { x: 7, y: 7 },
        depth: 4,
        seldepth: 6,
        nodes: 100,
        nps: 1000,
        timeMs: 5,
        score: { type: 'cp', value: 30 },
        lines: [{ multipv: 1, depth: 4, score: { type: 'cp', value: 30 }, pv: [{ x: 7, y: 7 }] }],
        engine: { name: 'Rapfi' },
      });
    }
    if (method === 'device.tap') {
      taps.push({ x: params!.x as number, y: params!.y as number });
      // 点完就落下：下一次识别看到那颗黑子。
      board[indexOf({ x: 7, y: 7 })] = 'black';
      return Promise.resolve({ tapped: true });
    }
    return Promise.resolve({});
  });
  const sdk = {
    context: { device: { id: 'dev', name: 'Phone' } },
    invoke: invoke as unknown as ExtensionSdk['invoke'],
    onContextChanged: () => () => undefined,
  };
  render(<GomokuApp sdk={sdk} />);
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
  // 只点了一次，点在 (7,7)：x = 0.1*400 + 7*0.05*400 = 180 → 0.45；y = 0.2*800 + 7*0.025*800 = 300 → 0.375。
  expect(taps).toHaveLength(1);
  expect(taps[0]!.x).toBeCloseTo(0.45);
  expect(taps[0]!.y).toBeCloseTo(0.375);
  expect(screen.getByRole('status')).toHaveTextContent('已下 1 步');
  // 整个面板还在（没有因为渲染异常被卸载），棋盘上多了那颗黑子，轮到敌方。
  expect(document.querySelectorAll('.gomoku-stone.is-black')).toHaveLength(1);
  expect(screen.getByText('轮到敌方')).toBeInTheDocument();
});
