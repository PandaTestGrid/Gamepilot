import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi, type Mock } from 'vitest';
import { emptyBoard, indexOf, rowsFromBoard, type Cell } from './board';
import type { ExtensionSdk, Move } from './sdk';
import { analysisFrom, useGo, type GoPosition } from './use-go';

let invoke: Mock<ExtensionSdk['invoke']>;
let sdk: ExtensionSdk;
let stored: unknown;
let resolvers: ((value: unknown) => void)[];

function position(side: 'black' | 'white', size = 19, ...stones: [number, number, 'black' | 'white'][]): GoPosition {
  const board: Cell[] = emptyBoard(size);
  for (const [x, y, who] of stones) board[indexOf({ x, y }, size)] = who;
  return { board, side };
}

function result(target: GoPosition, move: Move = { x: 3, y: 15 }) {
  const size = Math.round(Math.sqrt(target.board.length));
  return {
    size,
    board: rowsFromBoard(target.board),
    side: target.side,
    bestMove: move,
    winrate: 0.55,
    scoreLead: 1.5,
    visits: 120,
    timeMs: 900,
    nps: 130,
    lines: [
      { multipv: 1, move, visits: 80, winrate: 0.55, scoreLead: 1.5, pv: [move, { x: 15, y: 3 }, 'pass'] },
      { multipv: 2, move: { x: 15, y: 15 }, visits: 30, winrate: 0.52, scoreLead: 0.5, pv: [{ x: 15, y: 15 }] },
    ],
    engine: { name: 'KataGo', network: 'b10c128' },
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
      const board = input.board.flatMap((row) => [...row].map((c): Cell => (c === 'x' ? 'black' : c === 'o' ? 'white' : null)));
      return Promise.resolve(result({ board, side: input.side }, input.board.length >= 19 ? { x: 3, y: 15 } : { x: 2, y: 2 }));
    }
    return Promise.reject(new Error('unexpected'));
  });
  sdk = { context: { device: null }, invoke, onContextChanged: () => () => undefined };
});

it('analysisFrom：格式对就解析（含虚着），路数不对、坐标越界、缺字段就是 null', () => {
  const good = result(position('black'));
  const parsed = analysisFrom(good)!;
  expect(parsed.bestMove).toEqual({ x: 3, y: 15 });
  expect(parsed.lines[0]!.pv[2]).toBe('pass');
  expect(parsed.engine.network).toBe('b10c128');
  expect(analysisFrom({ ...good, bestMove: 'pass' })?.bestMove).toBe('pass');
  expect(analysisFrom({ ...good, size: 15 })).toBeNull();
  expect(analysisFrom({ ...good, bestMove: { x: 19, y: 0 } })).toBeNull();
  expect(analysisFrom({ ...good, side: 'red' })).toBeNull();
  expect(analysisFrom({ ...good, winrate: undefined })).toBeNull();
  expect(analysisFrom({ ...good, board: ['.'] })).toBeNull();
  expect(analysisFrom(null)).toBeNull();
});

it('搬进来一个局面就分析：按档位发访问数、思考时间、贴目、规则和候选数，结果对得上当前局面才画推荐', async () => {
  const { result: hook } = renderHook(() => useGo(sdk));
  const target = position('white', 19, [3, 3, 'black']);
  act(() => hook.current.loadPosition(target));
  await waitFor(() => expect(hook.current.analysis.status).toBe('done'));
  const call = invoke.mock.calls.find(([method]) => method === 'model.infer')!;
  expect(call[1]).toMatchObject({
    input: { side: 'white', visits: 120, multipv: 3, timeout_ms: 5000, komi: 7.5, rules: 'chinese' },
  });
  expect((call[1] as { input: { board: string[] } }).input.board).toHaveLength(19);
  expect(hook.current.bestMove).toEqual({ x: 3, y: 15 });
  expect(hook.current.size).toBe(19);
  expect(hook.current.lastResult?.engine.name).toBe('KataGo');
});

it('9 路、13 路局面照样分析，棋盘行数跟着变', async () => {
  const { result: hook } = renderHook(() => useGo(sdk));
  act(() => hook.current.loadPosition(position('black', 9)));
  await waitFor(() => expect(hook.current.analysis.status).toBe('done'));
  expect((invoke.mock.calls.find(([m]) => m === 'model.infer')![1] as { input: { board: string[] } }).input.board).toHaveLength(9);
  expect(hook.current.size).toBe(9);
});

it('轮到对方时只换局面不分析；「分析」可以手动触发', async () => {
  const { result: hook } = renderHook(() => useGo(sdk));
  act(() => hook.current.loadPosition(position('white', 19, [3, 3, 'black']), { analyse: false }));
  expect(invoke.mock.calls.some(([method]) => method === 'model.infer')).toBe(false);
  expect(hook.current.bestMove).toBeNull();
  act(() => hook.current.analyse());
  await waitFor(() => expect(hook.current.analysis.status).toBe('done'));
});

it('引擎建议虚着：bestMove 就是 pass', async () => {
  invoke.mockImplementation((method, params) => {
    if (method === 'storage.get') return Promise.resolve(stored);
    const input = (params as { input: { board: string[]; side: 'black' | 'white' } }).input;
    return Promise.resolve({ ...result(position(input.side), 'pass'), board: input.board });
  });
  const { result: hook } = renderHook(() => useGo(sdk));
  act(() => hook.current.loadPosition(position('black')));
  await waitFor(() => expect(hook.current.bestMove).toBe('pass'));
});

it('引擎出错、返回格式不对都给出明确原因', async () => {
  invoke.mockImplementation((method) => {
    if (method === 'storage.get') return Promise.resolve(stored);
    return Promise.reject(new Error('model inference failed'));
  });
  const { result: hook } = renderHook(() => useGo(sdk));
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
  const { result: hook } = renderHook(() => useGo(sdk));
  const first = position('black');
  act(() => hook.current.loadPosition(first));
  await waitFor(() => expect(resolvers).toHaveLength(1));
  const second = position('white', 19, [3, 3, 'black']);
  act(() => hook.current.loadPosition(second));
  await waitFor(() => expect(resolvers).toHaveLength(2));
  act(() => {
    resolvers[0]!(result(first));
    resolvers[1]!(result(second, { x: 9, y: 9 }));
  });
  await waitFor(() => expect(hook.current.analysis.status).toBe('done'));
  expect(hook.current.bestMove).toEqual({ x: 9, y: 9 });
});

it('新局面分析期间继续显示上一次的结果（lastResult），不会闪成空白', async () => {
  const { result: hook } = renderHook(() => useGo(sdk));
  act(() => hook.current.loadPosition(position('black')));
  await waitFor(() => expect(hook.current.analysis.status).toBe('done'));
  const before = hook.current.lastResult;
  invoke.mockImplementation((method) => {
    if (method === 'storage.get') return Promise.resolve(stored);
    return new Promise((resolve) => resolvers.push(resolve));
  });
  act(() => hook.current.loadPosition(position('white', 19, [3, 3, 'black'])));
  expect(hook.current.analysis.status).toBe('running');
  expect(hook.current.lastResult).toBe(before);
});

it('存档：AI 水平、贴目、规则和其它字段（背景、我方执黑白）互不覆盖；不合法的值用默认', async () => {
  stored = { value: { level: 4, komi: 6.5, rules: 'japanese', background: { mode: 'wallpaper', image: 'ink' }, mySide: 'white' } };
  const { result: hook } = renderHook(() => useGo(sdk));
  await waitFor(() => expect(hook.current.level).toBe(4));
  expect(hook.current.komi).toBe(6.5);
  expect(hook.current.rules).toBe('japanese');
  expect(hook.current.saved).toEqual({ background: { mode: 'wallpaper', image: 'ink' }, mySide: 'white' });
  act(() => hook.current.setLevel(1));
  expect(invoke).toHaveBeenLastCalledWith('storage.set', {
    value: { background: { mode: 'wallpaper', image: 'ink' }, mySide: 'white', level: 1, komi: 6.5, rules: 'japanese' },
  });
  act(() => hook.current.setKomi(7));
  act(() => hook.current.setRules('chinese'));
  expect(invoke).toHaveBeenLastCalledWith('storage.set', {
    value: { background: { mode: 'wallpaper', image: 'ink' }, mySide: 'white', level: 1, komi: 7, rules: 'chinese' },
  });
  act(() => hook.current.saveExtra('mySide', 'black'));
  expect(invoke).toHaveBeenLastCalledWith('storage.set', {
    value: { background: { mode: 'wallpaper', image: 'ink' }, mySide: 'black', level: 1, komi: 7, rules: 'chinese' },
  });

  stored = { value: { level: 99, komi: 3, rules: 'x' } };
  const second = renderHook(() => useGo(sdk));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('storage.get'));
  expect(second.result.current.level).toBe(2);
  expect(second.result.current.komi).toBe(7.5);
  expect(second.result.current.rules).toBe('chinese');
});
