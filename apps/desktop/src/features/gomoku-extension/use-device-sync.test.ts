import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi, type Mock } from 'vitest';
import { emptyBoard, indexOf, rowsFromBoard, type Cell, type Side } from './board';
import type { ExtensionSdk } from './sdk';
import { useDeviceSync } from './use-device-sync';
import type { GomokuController, GomokuPosition } from './use-gomoku';

const WIDTH = 400;
const HEIGHT = 800;
const GRID = { x0: 0.1, y0: 0.2, dx: 0.05, dy: 0.025 };

let invoke: Mock<ExtensionSdk['invoke']>;
let sdk: ExtensionSdk;
let loadPosition: Mock<(position: GomokuPosition, options?: { analyse?: boolean }) => void>;
let analyse: Mock<() => void>;
let saveExtra: Mock<(key: string, value: unknown) => void>;
let saved: Record<string, unknown>;

function boardOf(...stones: [number, number, Side][]): Cell[] {
  const board = emptyBoard();
  for (const [x, y, side] of stones) board[indexOf({ x, y })] = side;
  return board;
}

function recognises(board: Cell[], over: Record<string, unknown> = {}): void {
  invoke.mockImplementation((method) => {
    if (method === 'vision.gomoku') {
      return Promise.resolve({
        frameId: 'f1',
        width: WIDTH,
        height: HEIGHT,
        imageBase64: 'AAAA',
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
    loadPosition,
    analyse,
    saveExtra,
    get saved() {
      return saved;
    },
  } as unknown as GomokuController;
  return renderHook(() => useDeviceSync(sdk, controller, () => true));
}

beforeEach(() => {
  loadPosition = vi.fn();
  analyse = vi.fn();
  saveExtra = vi.fn();
  saved = {};
  invoke = vi.fn<ExtensionSdk['invoke']>(() => Promise.reject(new Error('unexpected')));
  sdk = { context: { device: { id: 'dev', name: 'Phone' } }, invoke, onContextChanged: () => () => undefined };
});

it('识别空棋盘：黑先，我方默认执黑 → 轮到我方，立刻分析', async () => {
  recognises(emptyBoard());
  const { result } = setup();
  await act(async () => result.current.sync());
  expect(result.current.error).toBe('');
  expect(result.current.status).toBe('空棋盘');
  expect(result.current.turn).toBe('black');
  expect(result.current.mySide).toBe('black');
  expect(loadPosition).toHaveBeenLastCalledWith(expect.objectContaining({ side: 'black' }), { analyse: true });
});

it('轮到谁由棋子数算出：黑多一子就轮白；轮到对方只换局面不分析，选了执白就分析', async () => {
  recognises(boardOf([7, 7, 'black']));
  const { result } = setup();
  await act(async () => result.current.sync());
  expect(result.current.turn).toBe('white');
  expect(loadPosition).toHaveBeenLastCalledWith(expect.objectContaining({ side: 'white' }), { analyse: false });
  // 改成执白：轮到我方，立刻分析（棋盘已经在了，所以直接 analyse）。
  act(() => result.current.setMySide('white'));
  expect(saveExtra).toHaveBeenCalledWith('mySide', 'white');
  expect(analyse).toHaveBeenCalledTimes(1);
  expect(result.current.mySide).toBe('white');
  // 再换回执黑：现在轮到对方，不分析。
  act(() => result.current.setMySide('black'));
  expect(analyse).toHaveBeenCalledTimes(1);
});

it('我方执黑白记在存档里：启动时读出来，用户改过之后以本地的为准', async () => {
  saved = { mySide: 'white' };
  recognises(boardOf([7, 7, 'black']));
  const { result } = setup();
  expect(result.current.mySide).toBe('white');
  await act(async () => result.current.sync());
  expect(loadPosition).toHaveBeenLastCalledWith(expect.objectContaining({ side: 'white' }), { analyse: true });
  act(() => result.current.setMySide('black'));
  expect(result.current.mySide).toBe('black');
});

it('棋子数不可能成立（黑白差太多）时不搬进来；不刷红字，状态条提示黑白各多少，下一次识别恢复后正常采纳', async () => {
  recognises(boardOf([7, 7, 'white']));
  const { result } = setup();
  await act(async () => result.current.sync());
  expect(loadPosition).not.toHaveBeenCalled();
  expect(result.current.error).toBe('');
  expect(result.current.status).toBe('棋子数对不上（黑 0、白 1）');
  recognises(boardOf([7, 7, 'black']));
  await act(async () => result.current.sync());
  expect(loadPosition).toHaveBeenCalledTimes(1);
  expect(result.current.status).toBe('已识别 1 子');
});

it('已经五连：搬进来显示结果，但不分析', async () => {
  const won = boardOf(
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
  recognises(won);
  const { result } = setup();
  await act(async () => result.current.sync());
  expect(result.current.status).toBe('黑方五连，已分出胜负');
  expect(loadPosition).toHaveBeenLastCalledWith(expect.objectContaining({ side: 'white' }), { analyse: false });
});

it('自动跟随时同一局面连续识别到两次才采纳（避开落子动画中途的画面）', async () => {
  recognises(boardOf([7, 7, 'black']));
  const { result } = setup();
  await act(async () => result.current.sync(true));
  expect(loadPosition).not.toHaveBeenCalled();
  await act(async () => result.current.sync(true));
  expect(loadPosition).toHaveBeenCalledTimes(1);
  // 局面没变就不再搬运。
  await act(async () => result.current.sync(true));
  expect(loadPosition).toHaveBeenCalledTimes(1);
});

it('「分析一次」：局面没变直接分析当前局面；新局面哪怕轮到对方也分析', async () => {
  recognises(boardOf([7, 7, 'black']));
  const { result } = setup();
  await act(async () => result.current.sync());
  expect(loadPosition).toHaveBeenCalledTimes(1);
  await act(async () => result.current.sync(false, true));
  expect(analyse).toHaveBeenCalledTimes(1);
  expect(loadPosition).toHaveBeenCalledTimes(1);
  recognises(boardOf([7, 7, 'black'], [8, 8, 'white'], [9, 9, 'black']));
  await act(async () => result.current.sync(false, true));
  expect(loadPosition).toHaveBeenLastCalledWith(expect.objectContaining({ side: 'white' }), { analyse: true });
});

it('最后一手：相邻两次识别之间多出来的那颗子；一次多颗或第一次识别没有', async () => {
  recognises(boardOf([7, 7, 'black']));
  const { result } = setup();
  await act(async () => result.current.sync());
  expect(result.current.lastStone).toBeNull();
  recognises(boardOf([7, 7, 'black'], [8, 8, 'white']));
  await act(async () => result.current.sync());
  expect(result.current.lastStone).toEqual({ x: 8, y: 8 });
});

it('画面里没有棋盘不是错误：不刷红字，画面照常更新，棋盘上的局面不动', async () => {
  recognises(emptyBoard(), { found: false, grid: null, stones: 0 });
  const { result } = setup();
  await act(async () => result.current.sync());
  expect(result.current.error).toBe('');
  expect(result.current.status).toBe('画面里没有找到棋盘');
  expect(result.current.frame?.frameId).toBe('f1');
  expect(loadPosition).not.toHaveBeenCalled();
});

it('还没重启的旧引擎：抛「没有找到棋盘」同样不刷红字；没有 vision.gomoku 方法提示重启', async () => {
  invoke.mockImplementation(() => Promise.reject(new Error('画面里没有找到棋盘：请确认棋盘完整可见')));
  const first = setup();
  await act(async () => first.result.current.sync());
  expect(first.result.current.error).toBe('');
  expect(first.result.current.status).toBe('画面里没有找到棋盘');

  invoke.mockImplementation(() => Promise.reject(new Error('扩展未提供此宿主方法')));
  const second = setup();
  await act(async () => second.result.current.sync());
  expect(second.result.current.error).toBe('引擎版本过旧，请重启 GamePilot');
});

it('引擎给的网格（归一化）换算成画面像素；手动校准的优先，「恢复自动」回到引擎的', async () => {
  recognises(emptyBoard());
  const { result } = setup();
  await act(async () => result.current.sync());
  const auto = result.current.activeCalibration!;
  expect(auto.x0).toBeCloseTo(0.1 * WIDTH);
  expect(auto.y0).toBeCloseTo(0.2 * HEIGHT);
  expect(auto.dx).toBeCloseTo(0.05 * WIDTH);
  expect(auto.dy).toBeCloseTo(0.025 * HEIGHT);
  expect(result.current.hasGridOverride).toBe(false);

  act(() => result.current.previewGrid({ x0: 11, y0: 22, dx: 33, dy: 34 }));
  expect(result.current.activeCalibration).toMatchObject({ x0: 11, dx: 33 });
  act(() => result.current.commitGrid({ x0: 12, y0: 23, dx: 33, dy: 34 }));
  expect(result.current.hasGridOverride).toBe(true);
  // 下一次识别后仍然用手动网格。
  await act(async () => result.current.sync());
  expect(result.current.activeCalibration).toMatchObject({ x0: 12, y0: 23 });
  act(() => result.current.clearGrid());
  expect(result.current.activeCalibration).toEqual(auto);
  act(() => result.current.commitGrid({ x0: 1, y0: 1, dx: 1, dy: 1 }));
  expect(result.current.hasGridOverride).toBe(false);
});

it('不闪：自动识别是静默的（不动「忙」）；同样的识别结果、网格、画面保持同一个对象', async () => {
  recognises(boardOf([7, 7, 'black']));
  const { result } = setup();
  let pending: Promise<void> = Promise.resolve();
  act(() => {
    pending = result.current.sync(true);
  });
  expect(result.current.busy).toBe(false);
  await act(async () => pending);
  await act(async () => result.current.sync(true));
  const first = { recognition: result.current.recognition, grid: result.current.modelCalibration, frame: result.current.frame };
  expect(first.recognition).not.toBeNull();
  for (let i = 0; i < 3; i += 1) await act(async () => result.current.sync(true));
  expect(result.current.recognition).toBe(first.recognition);
  expect(result.current.modelCalibration).toBe(first.grid);
  // 没在校准时，新画面不会触发渲染。
  expect(result.current.frame).toBe(first.frame);
  // 手动点「分析一次」才显示忙。
  act(() => {
    pending = result.current.sync();
  });
  expect(result.current.busy).toBe(true);
  await act(async () => pending);
  expect(result.current.busy).toBe(false);
});

it('校准时（watchFrame）每次识别都带回新画面，完成后又不再刷新', async () => {
  recognises(emptyBoard());
  const { result } = setup();
  await act(async () => result.current.sync(true));
  const hidden = result.current.frame;
  await act(async () => {
    result.current.watchFrame(true);
    await Promise.resolve();
  });
  await act(async () => result.current.sync(true));
  expect(result.current.frame).not.toBe(hidden);
  const shown = result.current.frame;
  await act(async () => result.current.sync(true));
  expect(result.current.frame).not.toBe(shown);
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
