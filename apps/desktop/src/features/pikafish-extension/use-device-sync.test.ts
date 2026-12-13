import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi, type Mock } from 'vitest';
import { pieceCode } from './board-diff';
import { applyMove } from './moves';
import { parseUci, startPosition } from './position';
import type { ExtensionSdk } from './sdk';
import { useDeviceSync } from './use-device-sync';
import type { PikafishController } from './use-pikafish';
import type { Position } from './types';

const START_ROWS = ['rnbakabnr', '.........', '.c.....c.', 'p.p.p.p.p', '.........', '.........','P.P.P.P.P', '.C.....C.', '.........', 'RNBAKABNR'];
const WIDTH = 400;
const HEIGHT = 440;

let invoke: Mock<ExtensionSdk['invoke']>;
let loadPosition: Mock<(position: Position, options?: { analyse?: boolean }) => void>;
let sdk: ExtensionSdk;

function setup(position: Position = startPosition()) {
  // 和真实控制器一致：搬运过的局面就是当前局面。
  let current = position;
  const controller = {
    loadPosition: (next: Position, options?: { analyse?: boolean }) => {
      current = next;
      loadPosition(next, options);
    },
    get position() {
      return current;
    },
  } as unknown as PikafishController;
  return renderHook(() => useDeviceSync(sdk, controller, () => true));
}

beforeEach(() => {
  loadPosition = vi.fn<(position: Position, options?: { analyse?: boolean }) => void>();
  invoke = vi.fn<ExtensionSdk['invoke']>((method) => {
    if (method === 'vision.capture') {
      return Promise.resolve({ frameId: `f${Math.random()}`, width: WIDTH, height: HEIGHT, imageBase64: 'AAAA' });
    }
    // 默认模拟没有棋盘模型的引擎。
    if (method === 'vision.chess') return Promise.reject(new Error('扩展未提供此宿主方法'));
    return Promise.reject(new Error('unexpected'));
  });
  sdk = { context: { device: { id: 'dev', name: 'Phone' } }, invoke, onContextChanged: () => () => undefined };
});

it('识别出不可能的局面（将帅照面）时不搬到棋盘，给出原因', async () => {
  const board = startPosition().board.slice();
  board[31] = null;
  board[58] = null;
  modelReturns({ ...startPosition(), board }, 'red');
  const { result } = setup();
  await act(async () => result.current.sync());
  expect(loadPosition).not.toHaveBeenCalled();
  expect(result.current.error).toContain('认出的局面不成立');
});

it('用棋盘模型识别：网格、局面、截图都由模型给出', async () => {
  invoke.mockImplementation((async (method: string) => {
    if (method === 'vision.chess') {
      return {
        frameId: 'f1',
        width: WIDTH,
        height: HEIGHT,
        imageBase64: 'AAAA',
        board: START_ROWS,
        camp: 'red',
        grid: { x0: 0.1, y0: 0.2, dx: 0.1, dy: 0.07 },
        pieces: 32,
      };
    }
    return Promise.reject(new Error('unexpected'));
  }));
  const { result } = setup();
  await act(async () => result.current.sync());
  expect(result.current.error).toBe('');
  expect(result.current.status).toContain('已识别 32 子');
  expect(loadPosition).toHaveBeenCalledTimes(1);
  // 引擎给的交叉点网格就是标定：点击和画面标注都用它，不需要用户标定。
  expect(result.current.activeCalibration).toMatchObject({ redOnTop: false });
  expect(result.current.activeCalibration?.dx).toBeCloseTo(0.1 * WIDTH);
  expect(result.current.activeCalibration?.y0).toBeCloseTo(0.2 * HEIGHT);
  expect(result.current.frame).not.toBeNull();
  await act(async () => result.current.sync());
  // 局面没变就不再搬运。
  expect(loadPosition).toHaveBeenCalledTimes(1);
});

it('自动跟随时同一局面连续识别到两次才采纳；画面下方是黑方时红在上', async () => {
  invoke.mockImplementation((async (method: string) => {
    if (method === 'vision.chess') {
      return {
        frameId: 'f1',
        width: WIDTH,
        height: HEIGHT,
        imageBase64: 'AAAA',
        board: START_ROWS,
        camp: 'black',
        grid: { x0: 0.1, y0: 0.2, dx: 0.1, dy: 0.07 },
        pieces: 32,
      };
    }
    return Promise.reject(new Error('unexpected'));
  }));
  const { result } = setup();
  await act(async () => result.current.sync(true));
  expect(loadPosition).not.toHaveBeenCalled();
  await act(async () => result.current.sync(true));
  expect(loadPosition).toHaveBeenCalledTimes(1);
  expect(result.current.activeCalibration?.redOnTop).toBe(true);
});

function rowsOf(board: ReturnType<typeof startPosition>['board']): string[] {
  return Array.from({ length: 10 }, (_, rank) =>
    Array.from({ length: 9 }, (_, file) => {
      const piece = board[rank * 9 + file];
      return piece ? pieceCode(piece) : '.';
    }).join(''),
  );
}

function modelReturns(position: ReturnType<typeof startPosition>, camp: 'red' | 'black'): void {
  invoke.mockImplementation((async (method: string) => {
    if (method === 'vision.chess') {
      return {
        frameId: 'f1',
        width: WIDTH,
        height: HEIGHT,
        imageBase64: 'AAAA',
        board: rowsOf(position.board),
        camp,
        grid: { x0: 0.1, y0: 0.2, dx: 0.1, dy: 0.07 },
        pieces: 32,
      };
    }
    return Promise.reject(new Error('unexpected'));
  }));
}

it('只在轮到我方时分析：我走完等对方，对方走完再分析', async () => {
  const { result } = setup();
  // 开局：红先，我执红 → 轮到我，分析。
  modelReturns(startPosition(), 'red');
  await act(async () => result.current.sync());
  expect(result.current.mySide).toBe('red');
  expect(result.current.turn).toBe('red');
  expect(loadPosition).toHaveBeenLastCalledWith(expect.objectContaining({ side: 'red' }), { analyse: true });

  // 我（红）走了炮二平五 → 轮到黑方，不分析。
  const mine = applyMove(startPosition(), parseUci('h2e2'));
  modelReturns(mine, 'red');
  await act(async () => result.current.sync());
  expect(result.current.turn).toBe('black');
  expect(loadPosition).toHaveBeenLastCalledWith(expect.objectContaining({ side: 'black' }), { analyse: false });

  // 对方走了马 → 轮到我，分析。
  const theirs = applyMove(mine, parseUci('h9g7'));
  modelReturns(theirs, 'red');
  await act(async () => result.current.sync());
  expect(result.current.turn).toBe('red');
  expect(loadPosition).toHaveBeenLastCalledWith(expect.objectContaining({ side: 'red' }), { analyse: true });
});

it('不闪：自动识别是静默的，期间不会让「忙」状态来回切换', async () => {
  modelReturns(startPosition(), 'red');
  const { result } = setup();
  let pending: Promise<void> = Promise.resolve();
  act(() => {
    pending = result.current.sync(true);
  });
  expect(result.current.busy).toBe(false);
  await act(async () => pending);
  expect(result.current.busy).toBe(false);
  // 手动点「选取棋盘」才显示忙。
  act(() => {
    pending = result.current.sync();
  });
  expect(result.current.busy).toBe(true);
  await act(async () => pending);
  expect(result.current.busy).toBe(false);
});

it('不闪：连续识别到同样的局面和网格，识别结果、网格、截图都保持同一个对象，不重复渲染', async () => {
  modelReturns(startPosition(), 'red');
  const { result } = setup();
  await act(async () => result.current.sync(true));
  await act(async () => result.current.sync(true));
  const first = {
    recognition: result.current.recognition,
    grid: result.current.modelCalibration,
    frame: result.current.frame,
  };
  expect(first.recognition).not.toBeNull();
  for (let i = 0; i < 3; i += 1) await act(async () => result.current.sync(true));
  expect(result.current.recognition).toBe(first.recognition);
  expect(result.current.modelCalibration).toBe(first.grid);
  // 没在显示截图时，新截图不会触发渲染。
  expect(result.current.frame).toBe(first.frame);
});

it('显示截图时（watchFrame）每次识别都带回新截图，隐藏后又不再刷新', async () => {
  modelReturns(startPosition(), 'red');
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
it('第一次识别不是开局：默认轮到我方；执黑时我方就是黑方', async () => {
  const midgame = applyMove(applyMove(startPosition(), parseUci('h2e2')), parseUci('h9g7'));
  modelReturns(midgame, 'black');
  const { result } = setup();
  await act(async () => result.current.sync());
  expect(result.current.mySide).toBe('black');
  expect(result.current.turn).toBe('black');
  expect(loadPosition).toHaveBeenLastCalledWith(expect.objectContaining({ side: 'black' }), { analyse: true });
});

it('轮到谁推断错了可以手动切换：切到对方不分析，切回我方立即分析', async () => {
  const midgame = applyMove(applyMove(startPosition(), parseUci('h2e2')), parseUci('h9g7'));
  modelReturns(midgame, 'red');
  const { result } = setup(midgame);
  await act(async () => result.current.sync());
  expect(result.current.turn).toBe('red');
  act(() => result.current.flipTurn());
  expect(result.current.turn).toBe('black');
  expect(loadPosition).toHaveBeenLastCalledWith(expect.objectContaining({ side: 'black' }), { analyse: false });
  act(() => result.current.flipTurn());
  expect(result.current.turn).toBe('red');
  expect(loadPosition).toHaveBeenLastCalledWith(expect.objectContaining({ side: 'red' }), { analyse: true });
});
it('手动校准的网格优先于模型网格（不存档）；「恢复自动」回到模型网格', async () => {
  modelReturns(startPosition(), 'red');
  const { result } = setup();
  await act(async () => result.current.sync());
  const auto = result.current.activeCalibration;
  expect(auto?.dx).toBeCloseTo(0.1 * WIDTH);
  expect(result.current.hasGridOverride).toBe(false);

  act(() => result.current.previewGrid({ x0: 11, y0: 22, dx: 33, dy: 34, redOnTop: false }));
  expect(result.current.activeCalibration).toMatchObject({ x0: 11, y0: 22, dx: 33, dy: 34 });

  act(() => result.current.commitGrid({ x0: 12, y0: 23, dx: 33, dy: 34, redOnTop: false }));
  expect(result.current.hasGridOverride).toBe(true);
  // 下一次识别后仍然用手动网格，红在上始终跟着模型认出的阵营。
  await act(async () => result.current.sync());
  expect(result.current.activeCalibration).toMatchObject({ x0: 12, y0: 23, redOnTop: false });

  act(() => result.current.clearGrid());
  expect(result.current.hasGridOverride).toBe(false);
  expect(result.current.activeCalibration).toEqual(auto);
});
it('旧引擎的识别结果没有交叉点网格时，明确提示重启而不是含糊报错', async () => {
  invoke.mockImplementation((async (method: string) => {
    if (method === 'vision.chess') {
      return { frameId: 'f1', width: WIDTH, height: HEIGHT, imageBase64: 'AAAA', board: START_ROWS, camp: 'red', pieces: 32 };
    }
    return Promise.reject(new Error('unexpected'));
  }));
  const { result } = setup();
  await act(async () => result.current.sync());
  expect(result.current.error).toBe('引擎版本过旧，请重启 GamePilot');
  expect(loadPosition).not.toHaveBeenCalled();
});
it('画面里没有棋盘（空棋盘、别的界面）不是错误：不刷红字，截图照常更新，棋盘上的局面不动', async () => {
  invoke.mockImplementation((async (method: string) => {
    if (method === 'vision.chess') {
      return {
        frameId: 'f9',
        width: WIDTH,
        height: HEIGHT,
        imageBase64: 'AAAA',
        found: false,
        board: Array.from({ length: 10 }, () => '.........'),
        camp: 'red',
        grid: null,
        pieces: 0,
      };
    }
    return Promise.reject(new Error('unexpected'));
  }));
  const { result } = setup();
  await act(async () => result.current.sync());
  expect(result.current.error).toBe('');
  expect(result.current.status).toBe('画面里没有找到棋盘');
  expect(result.current.frame?.frameId).toBe('f9');
  expect(loadPosition).not.toHaveBeenCalled();
});

it('还没重启的旧引擎抛出「没有找到棋盘」时同样不刷红字', async () => {
  invoke.mockImplementation((async (method: string) => {
    if (method === 'vision.chess') throw new Error('画面里没有找到棋盘：请确认棋盘完整可见');
    return Promise.reject(new Error('unexpected'));
  }));
  const { result } = setup();
  await act(async () => result.current.sync());
  expect(result.current.error).toBe('');
  expect(result.current.status).toBe('画面里没有找到棋盘');
  expect(loadPosition).not.toHaveBeenCalled();
});
it('棋盘上一个棋子都没有（空棋盘）：不报错、不改棋盘页，网格照常给出', async () => {
  invoke.mockImplementation((async (method: string) => {
    if (method === 'vision.chess') {
      return {
        frameId: 'f1',
        width: WIDTH,
        height: HEIGHT,
        imageBase64: 'AAAA',
        board: Array.from({ length: 10 }, () => '.........'),
        camp: 'red',
        grid: { x0: 0.1, y0: 0.2, dx: 0.1, dy: 0.07 },
        pieces: 0,
      };
    }
    return Promise.reject(new Error('unexpected'));
  }));
  const { result } = setup();
  await act(async () => result.current.sync());
  expect(result.current.error).toBe('');
  expect(result.current.status).toBe('棋盘上没有棋子');
  expect(loadPosition).not.toHaveBeenCalled();
});
it('没有设备、或没有棋盘识别模型时给出明确提示而不是静默失败', async () => {
  sdk = { ...sdk, context: { device: null } };
  const { result } = setup();
  await act(async () => result.current.refresh());
  expect(result.current.error).toBe('先选择并连接设备');
  sdk = { ...sdk, context: { device: { id: 'dev', name: 'Phone' } } };
  const second = setup();
  await act(async () => second.result.current.sync());
  expect(second.result.current.error).toBe('没有棋盘识别模型，请更新扩展并重启 GamePilot');
});

it('缺少 vision.read 权限时提示更新扩展', async () => {
  invoke.mockRejectedValue(new Error('Extension permission denied'));
  const { result } = setup();
  await act(async () => result.current.refresh());
  expect(result.current.error).toBe('扩展缺少 vision.read 权限，请更新扩展');
});

it('「分析一次」：识别后不管轮到谁都分析；局面没变也要分析当前局面', async () => {
  const analyse = vi.fn();
  let current = startPosition();
  const controller = {
    loadPosition: (next: Position, options?: { analyse?: boolean }) => {
      current = next;
      loadPosition(next, options);
    },
    analyse,
    get position() {
      return current;
    },
  } as unknown as PikafishController;
  // 对方走棋的局面：红走了炮二平五，轮到黑方（我方执红）。
  modelReturns(startPosition(), 'red');
  const { result } = renderHook(() => useDeviceSync(sdk, controller, () => true));
  await act(async () => result.current.sync());
  modelReturns(applyMove(startPosition(), parseUci('h2e2')), 'red');
  await act(async () => result.current.sync());
  expect(loadPosition).toHaveBeenLastCalledWith(expect.objectContaining({ side: 'black' }), { analyse: false });
  // 同一个局面再来一次「分析一次」：局面没变，直接分析当前局面。
  await act(async () => result.current.sync(false, true));
  expect(analyse).toHaveBeenCalledTimes(1);
  // 新局面 + 分析一次：搬运时就要求分析，哪怕轮到对方。
  modelReturns(applyMove(applyMove(startPosition(), parseUci('h2e2')), parseUci('h9g7')), 'red');
  await act(async () => result.current.sync(false, true));
  expect(loadPosition).toHaveBeenLastCalledWith(expect.objectContaining({ side: 'red' }), { analyse: true });
});
