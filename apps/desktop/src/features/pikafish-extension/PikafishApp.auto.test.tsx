import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { PikafishApp } from './PikafishApp';
import { parseUci, startPosition } from './position';
import { applyMove } from './moves';
import { pieceCode } from './board-diff';
import type { ExtensionSdk } from './sdk';

beforeAll(() => {
  Element.prototype.getClientRects = () => [{}] as unknown as DOMRectList;
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 520 });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 640 });
});
afterEach(() => vi.useRealTimers());

function rowsOf(board: ReturnType<typeof startPosition>['board']): string[] {
  return Array.from({ length: 10 }, (_, rank) =>
    Array.from({ length: 9 }, (_, file) => {
      const piece = board[rank * 9 + file];
      return piece ? pieceCode(piece) : '.';
    }).join(''),
  );
}

it('开着自动识别和自动走棋跑一阵：不抛错、不死循环、棋盘一直在', async () => {
  vi.useFakeTimers();
  const errors: unknown[] = [];
  const spy = vi.spyOn(console, 'error').mockImplementation((...args) => {
    errors.push(args);
  });
  let board = startPosition();
  let moved = false;
  const invoke = vi.fn((method: string, params?: Record<string, unknown>) => {
    if (method === 'storage.get') return Promise.resolve({ value: { depth: 12, multipv: 3 } });
    if (method === 'vision.chess') {
      return Promise.resolve({
        frameId: 'f1',
        width: 400,
        height: 800,
        imageBase64: 'AAAA',
        board: rowsOf(board.board),
        camp: 'red',
        grid: { x0: 0.1, y0: 0.2, dx: 0.1, dy: 0.07 },
        pieces: 32,
      });
    }
    if (method === 'vision.capture') return Promise.resolve({ frameId: 'f1', width: 400, height: 800, imageBase64: 'AAAA' });
    if (method === 'model.infer') {
      const fen = (params as { input: { fen: string } }).input.fen;
      return Promise.resolve({
        fen,
        bestMove: 'h2e2',
        depth: 10,
        seldepth: 12,
        nodes: 1000,
        nps: 1,
        timeMs: 5,
        score: { type: 'cp', value: 30 },
        lines: [{ multipv: 1, depth: 10, score: { type: 'cp', value: 30 }, pv: ['h2e2', 'h9g7'] }],
        engine: { name: 'Pikafish' },
      });
    }
    if (method === 'device.tap') {
      // 点完就走成：下一次识别看到走子后的局面。
      if (!moved) board = applyMove(board, parseUci('h2e2'));
      moved = true;
      return Promise.resolve({ tapped: true });
    }
    return Promise.resolve({});
  });
  const sdk = {
    context: { device: { id: 'dev', name: 'Phone' } },
    invoke: invoke as unknown as ExtensionSdk['invoke'],
    onContextChanged: () => () => undefined,
  };
  render(<PikafishApp sdk={sdk} />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(50);
  });
  fireEvent.click(screen.getByRole('button', { name: '开始游戏' }));
  for (let i = 0; i < 20; i += 1) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
  }
  // 切换截图、切换轮到谁、拖滑杆。
  fireEvent.click(screen.getByRole('button', { name: '校准棋盘' }));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(3000);
  });
  fireEvent.click(screen.getByRole('button', { name: '完成' }));
  fireEvent.click(screen.getByRole('radio', { name: '轮到黑' }));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(3000);
  });
  spy.mockRestore();
  expect(errors).toEqual([]);
  // 整个面板还在（没有因为渲染异常被卸载）。
  expect(document.querySelector('.pikafish-device-backdrop')).not.toBeNull();
  expect(screen.getByRole('radio', { name: '轮到黑' })).toBeChecked();
  expect(invoke.mock.calls.filter(([m]) => m === 'vision.chess').length).toBeLessThan(80);
});
