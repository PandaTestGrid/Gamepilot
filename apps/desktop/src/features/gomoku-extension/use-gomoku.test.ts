import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi, type Mock } from 'vitest';
import { emptyBoard, indexOf, rowsFromBoard, type Cell } from './board';
import type { ExtensionSdk } from './sdk';
import { analysisFrom, useGomoku, type GomokuPosition } from './use-gomoku';

let invoke: Mock<ExtensionSdk['invoke']>;
let sdk: ExtensionSdk;
let stored: unknown;
let resolvers: ((value: unknown) => void)[];

function position(side: 'black' | 'white', ...stones: [number, number, 'black' | 'white'][]): GomokuPosition {
  const board: Cell[] = emptyBoard();
  for (const [x, y, who] of stones) board[indexOf({ x, y })] = who;
  return { board, side };
}

function result(target: GomokuPosition, move = { x: 7, y: 7 }) {
  return {
    board: rowsFromBoard(target.board),
    side: target.side,
    bestMove: move,
    depth: 12,
    seldepth: 20,
    nodes: 1000,
    nps: 5000,
    timeMs: 200,
    score: { type: 'cp', value: 120 },
    lines: [
      { multipv: 1, depth: 12, score: { type: 'cp', value: 120 }, pv: [move, { x: 8, y: 8 }] },
      { multipv: 2, depth: 12, score: { type: 'cp', value: 80 }, pv: [{ x: 6, y: 6 }] },
    ],
    engine: { name: 'Rapfi' },
  };
}

beforeEach(() => {
  stored = { value: null };
  resolvers = [];
  invoke = vi.fn<ExtensionSdk['invoke']>((method, params) => {
    if (method === 'storage.get') return Promise.resolve(stored);
    if (method === 'storage.set') return Promise.resolve({ saved: true });
    if (method === 'model.infer') {
      const input = (params as { input: { board: string[]; side: 'black' | 'white' } }).input;
      return Promise.resolve(result({ board: input.board.flatMap((row) => [...row].map((c): Cell => (c === 'x' ? 'black' : c === 'o' ? 'white' : null))), side: input.side }));
    }
    return Promise.reject(new Error('unexpected'));
  });
  sdk = { context: { device: null }, invoke, onContextChanged: () => () => undefined };
});

it('analysisFrom：格式对就解析，坐标越界或缺字段就是 null', () => {
  const good = result(position('black'));
  expect(analysisFrom(good)?.bestMove).toEqual({ x: 7, y: 7 });
  expect(analysisFrom(good)?.lines).toHaveLength(2);
  expect(analysisFrom({ ...good, bestMove: { x: 15, y: 0 } })).toBeNull();
  expect(analysisFrom({ ...good, side: 'red' })).toBeNull();
  expect(analysisFrom({ ...good, score: { type: 'cp' } })).toBeNull();
  expect(analysisFrom({ ...good, board: ['.'] })).toBeNull();
  expect(analysisFrom(null)).toBeNull();
});

it('搬进来一个局面就分析：按档位发深度、思考时间和候选数，结果对得上当前局面才画推荐', async () => {
  const { result: hook } = renderHook(() => useGomoku(sdk));
  const target = position('white', [7, 7, 'black']);
  act(() => hook.current.loadPosition(target));
  await waitFor(() => expect(hook.current.analysis.status).toBe('done'));
  const call = invoke.mock.calls.find(([method]) => method === 'model.infer')!;
  expect(call[1]).toMatchObject({
    input: { side: 'white', depth: 12, multipv: 3, timeout_ms: 2000, rule: 'freestyle' },
  });
  expect((call[1] as { input: { board: string[] } }).input.board[7]).toBe('.......x.......');
  expect(hook.current.bestMove).toEqual({ x: 7, y: 7 });
  expect(hook.current.lastResult?.engine.name).toBe('Rapfi');
});

it('轮到对方时只换局面不分析；「分析」可以手动触发', async () => {
  const { result: hook } = renderHook(() => useGomoku(sdk));
  act(() => hook.current.loadPosition(position('white', [7, 7, 'black']), { analyse: false }));
  expect(invoke.mock.calls.some(([method]) => method === 'model.infer')).toBe(false);
  expect(hook.current.bestMove).toBeNull();
  act(() => hook.current.analyse());
  await waitFor(() => expect(hook.current.analysis.status).toBe('done'));
});

it('已经分出胜负的局面：自动触发时静默跳过，手动分析才报原因', () => {
  const won = position(
    'white',
    [3, 3, 'black'],
    [4, 3, 'black'],
    [5, 3, 'black'],
    [6, 3, 'black'],
    [7, 3, 'black'],
    [3, 5, 'white'],
    [4, 5, 'white'],
    [5, 5, 'white'],
    [6, 5, 'white'],
  );
  const { result: hook } = renderHook(() => useGomoku(sdk));
  act(() => hook.current.loadPosition(won));
  expect(invoke.mock.calls.some(([method]) => method === 'model.infer')).toBe(false);
  expect(hook.current.analysis.status).toBe('idle');
  expect(hook.current.canAnalyse).toBe(false);
  act(() => hook.current.analyse());
  expect(hook.current.analysis.error).toBe('已经分出胜负');
});

it('引擎出错、返回格式不对都给出明确原因', async () => {
  invoke.mockImplementation((method) => {
    if (method === 'storage.get') return Promise.resolve(stored);
    return Promise.reject(new Error('model inference failed'));
  });
  const { result: hook } = renderHook(() => useGomoku(sdk));
  act(() => hook.current.loadPosition(position('black')));
  await waitFor(() => expect(hook.current.analysis.status).toBe('error'));
  expect(hook.current.analysis.error).toContain('model inference failed');

  invoke.mockImplementation((method) => {
    if (method === 'storage.get') return Promise.resolve(stored);
    return Promise.resolve({ nonsense: true });
  });
  act(() => hook.current.loadPosition(position('black')));
  await waitFor(() => expect(hook.current.analysis.error).toBe('模型返回格式错误'));
});

it('分析途中局面又变了：旧的结果作废，不会画到新局面上', async () => {
  invoke.mockImplementation((method) => {
    if (method === 'storage.get') return Promise.resolve(stored);
    return new Promise((resolve) => resolvers.push(resolve));
  });
  const { result: hook } = renderHook(() => useGomoku(sdk));
  const first = position('black');
  act(() => hook.current.loadPosition(first));
  await waitFor(() => expect(resolvers).toHaveLength(1));
  const second = position('white', [7, 7, 'black']);
  act(() => hook.current.loadPosition(second));
  await waitFor(() => expect(resolvers).toHaveLength(2));
  act(() => {
    resolvers[0]!(result(first));
    resolvers[1]!(result(second, { x: 8, y: 8 }));
  });
  await waitFor(() => expect(hook.current.analysis.status).toBe('done'));
  expect(hook.current.bestMove).toEqual({ x: 8, y: 8 });
});

it('新局面分析期间继续显示上一次的结果（lastResult），不会闪成空白', async () => {
  const { result: hook } = renderHook(() => useGomoku(sdk));
  act(() => hook.current.loadPosition(position('black')));
  await waitFor(() => expect(hook.current.analysis.status).toBe('done'));
  const before = hook.current.lastResult;
  invoke.mockImplementation((method) => {
    if (method === 'storage.get') return Promise.resolve(stored);
    return new Promise((resolve) => resolvers.push(resolve));
  });
  act(() => hook.current.loadPosition(position('white', [7, 7, 'black'])));
  expect(hook.current.analysis.status).toBe('running');
  expect(hook.current.lastResult).toBe(before);
});

it('存档：AI 水平和其它字段（背景、我方执黑白）互不覆盖；不合法的档位用默认档', async () => {
  stored = { value: { level: 4, background: { mode: 'wallpaper', image: 'ink' }, mySide: 'white' } };
  const { result: hook } = renderHook(() => useGomoku(sdk));
  await waitFor(() => expect(hook.current.level).toBe(4));
  expect(hook.current.saved).toEqual({ background: { mode: 'wallpaper', image: 'ink' }, mySide: 'white' });
  act(() => hook.current.setLevel(1));
  expect(invoke).toHaveBeenLastCalledWith('storage.set', {
    value: { background: { mode: 'wallpaper', image: 'ink' }, mySide: 'white', level: 1 },
  });
  act(() => hook.current.saveExtra('mySide', 'black'));
  expect(invoke).toHaveBeenLastCalledWith('storage.set', {
    value: { background: { mode: 'wallpaper', image: 'ink' }, mySide: 'black', level: 1 },
  });

  stored = { value: { level: 99 } };
  const second = renderHook(() => useGomoku(sdk));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('storage.get'));
  expect(second.result.current.level).toBe(2);
});
