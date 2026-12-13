import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi, type Mock } from 'vitest';
import { emptyBoard, indexOf, positionKey, rowsFromBoard, type Cell, type Side } from './board';
import type { ExtensionSdk } from './sdk';
import { useDeviceSync } from './use-device-sync';
import type { GoController, GoPosition } from './use-go';

const WIDTH = 400;
const HEIGHT = 800;
const GRID = { x0: 0.1, y0: 0.2, dx: 0.04, dy: 0.02 };

let invoke: Mock<ExtensionSdk['invoke']>;
let sdk: ExtensionSdk;
let loadPosition: Mock<(position: GoPosition, options?: { analyse?: boolean }) => void>;
let analyse: Mock<() => void>;
let saveExtra: Mock<(key: string, value: unknown) => void>;
let saved: Record<string, unknown>;
let size: number;

function boardOf(n: number, ...stones: [number, number, Side][]): Cell[] {
  const board = emptyBoard(n);
  for (const [x, y, side] of stones) board[indexOf({ x, y }, n)] = side;
  return board;
}

function recognises(board: Cell[], over: Record<string, unknown> = {}): void {
  const n = Math.round(Math.sqrt(board.length));
  invoke.mockImplementation((method) => {
    if (method === 'vision.go') {
      return Promise.resolve({
        frameId: 'f1',
        width: WIDTH,
        height: HEIGHT,
        imageBase64: 'AAAA',
        size: n,
        board: rowsFromBoard(board),
        grid: GRID,
        stones: board.filter(Boolean).length,
        ...over,
      });
    }
    if (method === 'vision.capture') {
      return Promise.resolve({ frameId: 'f2', width: WIDTH, height: HEIGHT, imageBase64: 'AAAA' });
    }
    return Promise.reject(new Error('unexpected'));
  });
}

function setup() {
  const controller = {
    loadPosition: (next: GoPosition, options?: { analyse?: boolean }) => {
      size = Math.round(Math.sqrt(next.board.length));
      loadPosition(next, options);
    },
    analyse,
    saveExtra,
    get size() {
      return size;
    },
    get saved() {
      return saved;
    },
  } as unknown as GoController;
  return renderHook(() => useDeviceSync(sdk, controller, () => true));
}

beforeEach(() => {
  loadPosition = vi.fn();
  analyse = vi.fn();
  saveExtra = vi.fn();
  saved = {};
  size = 19;
  invoke = vi.fn<ExtensionSdk['invoke']>(() => Promise.reject(new Error('unexpected')));
  sdk = { context: { device: { id: 'dev', name: 'Phone' } }, invoke, onContextChanged: () => () => undefined };
});

it('第一次识别空棋盘：黑先，我方默认执黑 → 轮到我方，立刻分析', async () => {
  recognises(emptyBoard(19));
  const { result } = setup();
  await act(async () => result.current.sync());
  expect(result.current.error).toBe('');
  expect(result.current.status).toBe('空棋盘');
  expect(result.current.turn).toBe('black');
  expect(result.current.mySide).toBe('black');
  expect(loadPosition).toHaveBeenLastCalledWith(expect.objectContaining({ side: 'black' }), { analyse: true });
});

it('第一次看到有子的局面只能估：黑多就估轮白；轮到对方只换局面不分析', async () => {
  recognises(boardOf(19, [3, 3, 'black']));
  const { result } = setup();
  await act(async () => result.current.sync());
  expect(result.current.turn).toBe('white');
  expect(loadPosition).toHaveBeenLastCalledWith(expect.objectContaining({ side: 'white' }), { analyse: false });
  expect(result.current.adoptedKey).toBe(positionKey(boardOf(19, [3, 3, 'black']), 'white'));
});

it('之后轮到谁看新落的那颗子：白落子 → 轮黑；黑落子 → 轮白（9 路也一样）', async () => {
  recognises(boardOf(9, [2, 2, 'black']));
  const { result } = setup();
  await act(async () => result.current.sync());
  expect(result.current.turn).toBe('white');
  recognises(boardOf(9, [2, 2, 'black'], [6, 6, 'white']));
  await act(async () => result.current.sync());
  expect(result.current.turn).toBe('black');
  expect(loadPosition).toHaveBeenLastCalledWith(expect.objectContaining({ side: 'black' }), { analyse: true });
  recognises(boardOf(9, [2, 2, 'black'], [6, 6, 'white'], [4, 4, 'black']));
  await act(async () => result.current.sync());
  expect(result.current.turn).toBe('white');
  expect(loadPosition).toHaveBeenLastCalledWith(expect.objectContaining({ side: 'white' }), { analyse: false });
});

it('看不出新子（一次多颗、动画中途）：沿用原来的行棋方；手动切换过的也沿用', async () => {
  recognises(boardOf(19, [3, 3, 'black'], [15, 15, 'white']));
  const { result } = setup();
  await act(async () => result.current.sync());
  expect(result.current.turn).toBe('black');
  act(() => result.current.chooseTurn('white'));
  recognises(boardOf(19, [3, 3, 'black'], [15, 15, 'white'], [9, 9, 'black'], [3, 15, 'white']));
  await act(async () => result.current.sync());
  expect(result.current.turn).toBe('white');
});

it('手动切换轮到谁：存下新的行棋方，按新的行棋方重新交给分析（轮到我方才分析）', async () => {
  recognises(boardOf(19, [3, 3, 'black']));
  const { result } = setup();
  await act(async () => result.current.sync());
  expect(result.current.turn).toBe('white');
  act(() => result.current.chooseTurn('black'));
  expect(result.current.turn).toBe('black');
  expect(loadPosition).toHaveBeenLastCalledWith(expect.objectContaining({ side: 'black' }), { analyse: true });
  expect(result.current.adoptedKey).toBe(positionKey(boardOf(19, [3, 3, 'black']), 'black'));
  const calls = loadPosition.mock.calls.length;
  act(() => result.current.chooseTurn('black'));
  expect(loadPosition.mock.calls.length).toBe(calls);
  act(() => result.current.chooseTurn('white'));
  expect(loadPosition).toHaveBeenLastCalledWith(expect.objectContaining({ side: 'white' }), { analyse: false });
});

it('我方执黑白：存档；已经有局面且轮到新选的这方，立刻分析；存档里的启动时读出来', async () => {
  recognises(boardOf(19, [3, 3, 'black']));
  const { result } = setup();
  await act(async () => result.current.sync());
  act(() => result.current.setMySide('white'));
  expect(saveExtra).toHaveBeenCalledWith('mySide', 'white');
  expect(analyse).toHaveBeenCalledTimes(1);
  act(() => result.current.setMySide('black'));
  expect(analyse).toHaveBeenCalledTimes(1);

  saved = { mySide: 'white' };
  const second = setup();
  expect(second.result.current.mySide).toBe('white');
});

it('自动跟随时同一局面连续识别到两次才采纳；局面没变不再搬运', async () => {
  recognises(boardOf(19, [3, 3, 'black']));
  const { result } = setup();
  await act(async () => result.current.sync(true));
  expect(loadPosition).not.toHaveBeenCalled();
  await act(async () => result.current.sync(true));
  expect(loadPosition).toHaveBeenCalledTimes(1);
  await act(async () => result.current.sync(true));
  expect(loadPosition).toHaveBeenCalledTimes(1);
});

it('「分析一次」：局面没变直接分析当前局面；新局面哪怕轮到对方也分析', async () => {
  recognises(boardOf(19, [3, 3, 'black']));
  const { result } = setup();
  await act(async () => result.current.sync());
  await act(async () => result.current.sync(false, true));
  expect(analyse).toHaveBeenCalledTimes(1);
  expect(loadPosition).toHaveBeenCalledTimes(1);
  recognises(boardOf(19, [3, 3, 'black'], [15, 15, 'white'], [9, 9, 'black']));
  await act(async () => result.current.sync(false, true));
  expect(loadPosition).toHaveBeenLastCalledWith(expect.objectContaining({ side: 'white' }), { analyse: true });
});

it('最后一手：新落的那颗子；第一次识别、一次多颗没有', async () => {
  recognises(boardOf(19, [3, 3, 'black']));
  const { result } = setup();
  await act(async () => result.current.sync());
  expect(result.current.lastStone).toBeNull();
  recognises(boardOf(19, [3, 3, 'black'], [15, 15, 'white']));
  await act(async () => result.current.sync());
  expect(result.current.lastStone).toEqual({ x: 15, y: 15 });
});

it('画面里没有棋盘不是错误：不刷红字，画面照常更新，棋盘上的局面不动', async () => {
  recognises(emptyBoard(19), { found: false, grid: null, stones: 0 });
  const { result } = setup();
  await act(async () => result.current.sync());
  expect(result.current.error).toBe('');
  expect(result.current.status).toBe('画面里没有找到棋盘');
  expect(result.current.frame?.frameId).toBe('f1');
  expect(loadPosition).not.toHaveBeenCalled();
});

it('引擎没有 vision.go 方法提示重启；返回的路数和棋盘对不上给出明确错误', async () => {
  invoke.mockImplementation(() => Promise.reject(new Error('扩展未提供此宿主方法')));
  const first = setup();
  await act(async () => first.result.current.sync());
  expect(first.result.current.error).toBe('引擎版本过旧，请重启 GamePilot');

  recognises(boardOf(9), { size: 13 });
  const second = setup();
  await act(async () => second.result.current.sync());
  expect(second.result.current.error).toBe('棋盘识别返回的数据不对');
  expect(loadPosition).not.toHaveBeenCalled();
});

it('引擎给的网格（归一化）换算成画面像素；手动校准的优先，「恢复自动」回到引擎的', async () => {
  recognises(emptyBoard(19));
  const { result } = setup();
  await act(async () => result.current.sync());
  const auto = result.current.activeCalibration!;
  expect(auto.x0).toBeCloseTo(0.1 * WIDTH);
  expect(auto.dx).toBeCloseTo(0.04 * WIDTH);
  expect(auto.dy).toBeCloseTo(0.02 * HEIGHT);
  expect(result.current.hasGridOverride).toBe(false);
  act(() => result.current.previewGrid({ x0: 11, y0: 22, dx: 33, dy: 34 }));
  expect(result.current.activeCalibration).toMatchObject({ x0: 11, dx: 33 });
  act(() => result.current.commitGrid({ x0: 12, y0: 23, dx: 33, dy: 34 }));
  await act(async () => result.current.sync());
  expect(result.current.activeCalibration).toMatchObject({ x0: 12, y0: 23 });
  act(() => result.current.clearGrid());
  expect(result.current.activeCalibration).toEqual(auto);
  act(() => result.current.commitGrid({ x0: 1, y0: 1, dx: 1, dy: 1 }));
  expect(result.current.hasGridOverride).toBe(false);
});

it('没识别到棋盘时手动选路数：换成对应路数的空棋盘，局面清空', async () => {
  recognises(boardOf(19, [3, 3, 'black']));
  const { result } = setup();
  await act(async () => result.current.sync());
  expect(result.current.turn).toBe('white');
  act(() => result.current.chooseSize(9));
  expect(loadPosition).toHaveBeenLastCalledWith({ board: emptyBoard(9), side: 'black' }, { analyse: false });
  expect(result.current.turn).toBeNull();
  expect(result.current.adoptedKey).toBeNull();
  const calls = loadPosition.mock.calls.length;
  act(() => result.current.chooseSize(9));
  act(() => result.current.chooseSize(15));
  expect(loadPosition.mock.calls.length).toBe(calls);
});

it('不闪：自动识别是静默的（不动「忙」）；同样的识别结果、网格、画面保持同一个对象', async () => {
  recognises(boardOf(19, [3, 3, 'black']));
  const { result } = setup();
  let pending: Promise<void> = Promise.resolve();
  act(() => {
    pending = result.current.sync(true);
  });
  expect(result.current.busy).toBe(false);
  await act(async () => pending);
  await act(async () => result.current.sync(true));
  const first = { recognition: result.current.recognition, grid: result.current.modelCalibration, frame: result.current.frame };
  for (let i = 0; i < 3; i += 1) await act(async () => result.current.sync(true));
  expect(result.current.recognition).toBe(first.recognition);
  expect(result.current.modelCalibration).toBe(first.grid);
  expect(result.current.frame).toBe(first.frame);
  act(() => {
    pending = result.current.sync();
  });
  expect(result.current.busy).toBe(true);
  await act(async () => pending);
  expect(result.current.busy).toBe(false);
});

it('校准时（watchFrame）每次识别都带回新画面，完成后又不再刷新', async () => {
  recognises(emptyBoard(19));
  const { result } = setup();
  await act(async () => result.current.sync(true));
  const hidden = result.current.frame;
  await act(async () => {
    result.current.watchFrame(true);
    await Promise.resolve();
  });
  await act(async () => result.current.sync(true));
  expect(result.current.frame).not.toBe(hidden);
  act(() => result.current.watchFrame(false));
  const stopped = result.current.frame;
  await act(async () => result.current.sync(true));
  expect(result.current.frame).toBe(stopped);
});

it('没有设备时给出明确提示；缺少 vision.read 权限提示更新扩展', async () => {
  sdk = { ...sdk, context: { device: null } };
  const first = setup();
  await act(async () => first.result.current.sync());
  expect(first.result.current.error).toBe('先选择并连接设备');

  sdk = { ...sdk, context: { device: { id: 'dev', name: 'Phone' } } };
  invoke.mockRejectedValue(new Error('Extension permission denied'));
  const second = setup();
  await act(async () => second.result.current.refresh());
  expect(second.result.current.error).toBe('扩展缺少 vision.read 权限，请更新扩展');
});
