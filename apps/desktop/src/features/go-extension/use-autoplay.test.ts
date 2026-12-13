import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { emptyBoard, indexOf, positionKey, type Cell, type Side } from './board';
import type { ExtensionSdk, Move } from './sdk';
import type { TapMode } from './tap-mode';
import { BUSY_DELAY_MS, GRACE_MS, PROBE_MS, ROUNDS, TAP_GAP_MS, useAutoplay } from './use-autoplay';
import type { DeviceSync } from './use-device-sync';
import type { GoController } from './use-go';

const grid = { x0: 40, y0: 100, dx: 30, dy: 30 };
const frame = { frameId: 'f', width: 400, height: 800, imageBase64: '' };
const dev = { id: 'dev', name: 'Phone' };
const MOVE = { x: 7, y: 7 };
let invoke: ReturnType<typeof vi.fn>;
let sdk: ExtensionSdk;
let setAuto: ReturnType<typeof vi.fn>;

function boardOf(...stones: [number, number, Side][]): Cell[] {
  const board = emptyBoard(19);
  for (const [x, y, side] of stones) board[indexOf({ x, y }, 19)] = side;
  return board;
}

interface Over {
  side?: Side;
  mySide?: Side;
  board?: Cell[];
  bestMove?: Move | null;
  adoptedKey?: string | null;
  recognition?: Cell[] | null;
  ready?: boolean;
  grid?: boolean;
}

function props(over: Over = {}) {
  const board = over.board ?? emptyBoard(19);
  const side = over.side ?? 'black';
  const key = positionKey(board, side);
  const go = {
    position: { board, side },
    size: 19,
    key,
    bestMove: over.bestMove === undefined ? MOVE : over.bestMove,
    analysis: { status: 'done', result: null, error: '' },
  } as unknown as GoController;
  const ready = over.ready ?? true;
  const device = {
    device: ready ? dev : null,
    activeCalibration: ready && over.grid !== false ? grid : null,
    frame,
    recognition: over.recognition ?? null,
    adoptedKey: over.adoptedKey === undefined ? key : over.adoptedKey,
    mySide: over.mySide ?? 'black',
    setAuto,
  } as unknown as DeviceSync;
  return { go, device };
}

function setup(initial = props(), tapMode?: TapMode) {
  return renderHook((value: ReturnType<typeof props>) => useAutoplay(sdk, value.go, value.device, tapMode), {
    initialProps: initial,
  });
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

const stoneAt = (side: Side): Cell[] => boardOf([MOVE.x, MOVE.y, side]);

beforeEach(() => {
  vi.useFakeTimers();
  setAuto = vi.fn();
  invoke = vi.fn(() => Promise.resolve({ tapped: true }));
  sdk = { context: { device: dev }, invoke: invoke as ExtensionSdk['invoke'], onContextChanged: () => () => undefined };
});

afterEach(() => vi.useRealTimers());

it('没有设备时不能开启自动落子', () => {
  const { result: hook } = setup(props({ ready: false }));
  act(() => hook.current.setEnabled(true));
  expect(hook.current.enabled).toBe(false);
  expect(hook.current.error).toBe('先选择并连接设备');
  expect(invoke).not.toHaveBeenCalled();
});

it('轮到我方：只点一下推荐落点（归一化坐标），那颗子出现在画面里就计一步', async () => {
  const { result: hook, rerender } = setup();
  act(() => hook.current.setEnabled(true));
  expect(setAuto).toHaveBeenCalledWith(true);
  await advance(0);
  // 交叉点 (7, 7)：x = 40 + 7*30 = 250 → 250/400；y = 100 + 7*30 = 310 → 310/800。
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenLastCalledWith('device.tap', { deviceId: 'dev', x: 250 / 400, y: 310 / 800 });
  expect(hook.current.phase).toBe('verifying');
  rerender(props({ recognition: stoneAt('black') }));
  await advance(0);
  expect(hook.current.steps).toBe(1);
  expect(hook.current.phase).toBe('idle');
  expect(hook.current.enabled).toBe(true);
  expect(invoke).toHaveBeenCalledTimes(1);
});

it('没落下会自动重试：等满一轮画面还是没变就再点一次，落下后计一步', async () => {
  const { result: hook, rerender } = setup(props({ recognition: emptyBoard(19) }));
  act(() => hook.current.setEnabled(true));
  await advance(0);
  expect(invoke).toHaveBeenCalledTimes(1);
  await advance(ROUNDS[0].wait + 5);
  expect(hook.current.attempt).toBe(2);
  expect(invoke).toHaveBeenCalledTimes(2);
  rerender(props({ recognition: stoneAt('black') }));
  await advance(0);
  expect(hook.current.steps).toBe(1);
  expect(hook.current.attempt).toBe(1);
  expect(hook.current.enabled).toBe(true);
});

it('三轮都没落下：停止并说明游戏没有接受这一步', async () => {
  const { result: hook } = setup(props({ recognition: emptyBoard(19) }));
  act(() => hook.current.setEnabled(true));
  await advance(0);
  for (const round of ROUNDS) await advance(round.wait + 5);
  expect(hook.current.enabled).toBe(false);
  expect(hook.current.error).toContain('都没落下');
  expect(invoke).toHaveBeenCalledTimes(ROUNDS.length);
});

it('落点被对方占了（对手抢先走了）：这一步作废，不再点，也不关自动落子；新局面一来就重新出手', async () => {
  const { result: hook, rerender } = setup(props({ recognition: stoneAt('white') }));
  act(() => hook.current.setEnabled(true));
  await advance(0);
  await advance(ROUNDS[0].wait + 5);
  expect(hook.current.enabled).toBe(true);
  expect(hook.current.error).toBe('');
  expect(hook.current.phase).toBe('idle');
  expect(invoke).toHaveBeenCalledTimes(1);
  // 同一个局面不会再点；等识别到对手那一手之后的新局面（轮到我方、新的推荐）才重新出手。
  await advance(ROUNDS[0].wait * 3);
  expect(invoke).toHaveBeenCalledTimes(1);
  rerender(props({ board: stoneAt('white'), side: 'black', bestMove: { x: 8, y: 8 }, recognition: stoneAt('white') }));
  await advance(0);
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(hook.current.enabled).toBe(true);
});

it('画面变成了和预期都不一样的局面（先等一会儿，仍不一致）：这一步作废，不再盲目点击，也不关自动落子', async () => {
  const odd = boardOf([3, 3, 'white']);
  const { result: hook } = setup(props({ recognition: odd }));
  act(() => hook.current.setEnabled(true));
  await advance(0);
  await advance(ROUNDS[0].wait + 5);
  expect(hook.current.enabled).toBe(true);
  await advance(GRACE_MS + 5);
  expect(hook.current.enabled).toBe(true);
  expect(hook.current.error).toBe('');
  expect(hook.current.phase).toBe('idle');
  expect(invoke).toHaveBeenCalledTimes(1);
});

it('推荐落点上已经有棋子：一次都不点', async () => {
  const { result: hook } = setup(props({ board: stoneAt('white') }));
  act(() => hook.current.setEnabled(true));
  await advance(0);
  expect(invoke).not.toHaveBeenCalled();
  expect(hook.current.enabled).toBe(false);
  expect(hook.current.error).toContain('已经有棋子');
});

it('对手回合、棋盘与识别结果不一致、还没有推荐时不出手', async () => {
  const waiting = setup(props({ side: 'white', mySide: 'black' }));
  act(() => waiting.result.current.setEnabled(true));
  await advance(10);
  expect(invoke).not.toHaveBeenCalled();
  expect(waiting.result.current.myTurn).toBe(false);

  const stale = setup(props({ adoptedKey: 'other' }));
  act(() => stale.result.current.setEnabled(true));
  await advance(10);
  expect(invoke).not.toHaveBeenCalled();

  const noAdvice = setup(props({ bestMove: null }));
  act(() => noAdvice.result.current.setEnabled(true));
  await advance(10);
  expect(invoke).not.toHaveBeenCalled();
  expect(noAdvice.result.current.enabled).toBe(true);
});

it('点击通道忙是暂时的：稍等重试，不会因此停掉', async () => {
  invoke.mockRejectedValueOnce(new Error('Extension device input is busy')).mockResolvedValue({ tapped: true });
  const { result: hook } = setup(props({ recognition: emptyBoard(19) }));
  act(() => hook.current.setEnabled(true));
  await advance(BUSY_DELAY_MS + 20);
  expect(hook.current.enabled).toBe(true);
  expect(hook.current.error).toBe('');
  expect(invoke).toHaveBeenCalledTimes(2);
});

it('点击失败（例如缺权限）时关闭自动落子并提示更新扩展', async () => {
  invoke.mockRejectedValue(new Error('Extension permission denied'));
  const { result: hook } = setup();
  act(() => hook.current.setEnabled(true));
  await advance(0);
  expect(hook.current.enabled).toBe(false);
  expect(hook.current.error).toBe('扩展缺少 device.input 权限，请更新扩展');
});

it('还没认出棋盘（没有网格）时可以先开启，只是等着；设备断开就停止', async () => {
  const { result: hook, rerender } = setup(props({ grid: false }));
  act(() => hook.current.setEnabled(true));
  await advance(20);
  expect(hook.current.enabled).toBe(true);
  expect(invoke).not.toHaveBeenCalled();
  rerender(props({ ready: false }));
  expect(hook.current.enabled).toBe(false);
  expect(hook.current.error).toContain('设备已断开');
});

it('最佳着法是虚着：不点，只提示，开关保持', async () => {
  const { result: hook } = setup(props({ bestMove: 'pass' }));
  act(() => hook.current.setEnabled(true));
  await advance(50);
  expect(invoke).not.toHaveBeenCalled();
  expect(hook.current.passed).toBe(true);
  expect(hook.current.enabled).toBe(true);
  expect(hook.current.error).toBe('');
});

it('9 路棋盘：交叉点坐标按 9 路换算（点的是推荐落点那一格）', async () => {
  const board = emptyBoard(9);
  const nine = props({ board, bestMove: { x: 2, y: 6 } });
  (nine.go as unknown as { size: number }).size = 9;
  const { result: hook } = setup(nine);
  act(() => hook.current.setEnabled(true));
  await advance(0);
  // 网格 x0=40, dx=30：x = 40 + 2*30 = 100 → 100/400；y = 100 + 6*30 = 280 → 280/800。
  expect(invoke).toHaveBeenLastCalledWith('device.tap', { deviceId: 'dev', x: 100 / 400, y: 280 / 800 });
});

it('点两次方式：同一个点点两下（间隔 TAP_GAP_MS），落下后计一步', async () => {
  const { result: hook, rerender } = setup(props({ recognition: emptyBoard(19) }), 'two');
  act(() => hook.current.setEnabled(true));
  await advance(0);
  expect(invoke).toHaveBeenCalledTimes(1);
  await advance(TAP_GAP_MS + 5);
  expect(invoke).toHaveBeenCalledTimes(2);
  const [first, second] = invoke.mock.calls as [string, { x: number; y: number }][];
  expect(second![1]).toEqual(first![1]);
  rerender(props({ recognition: stoneAt('black') }));
  await advance(0);
  expect(hook.current.steps).toBe(1);
});

it('点一次方式：只点一下，没落下也不先缩短等待（第一轮等满）', async () => {
  const { result: hook } = setup(props({ recognition: emptyBoard(19) }), 'one');
  act(() => hook.current.setEnabled(true));
  await advance(0);
  await advance(PROBE_MS + 100);
  expect(invoke).toHaveBeenCalledTimes(1);
  await advance(ROUNDS[0].wait);
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(hook.current.attempt).toBe(2);
});

it('自动方式：第一下没落下，短等一会儿就再点一下确认；确认后落下，之后每步直接点两下', async () => {
  const { result: hook, rerender } = setup(props({ recognition: emptyBoard(19) }), 'auto');
  act(() => hook.current.setEnabled(true));
  await advance(0);
  expect(invoke).toHaveBeenCalledTimes(1);
  // 第一下点完等 PROBE_MS 没落下 → 马上第二下确认（这一轮是单点）。
  await advance(PROBE_MS + 5);
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(hook.current.attempt).toBe(2);
  rerender(props({ recognition: stoneAt('black') }));
  await advance(0);
  expect(hook.current.steps).toBe(1);
  // 下一步（新局面，我方再次出手）：学到了要点两下，一轮里点两下。
  invoke.mockClear();
  rerender(props({ board: stoneAt('black'), side: 'black', bestMove: { x: 9, y: 9 }, recognition: stoneAt('black') }));
  await advance(0);
  expect(invoke).toHaveBeenCalledTimes(1);
  await advance(TAP_GAP_MS + 5);
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(hook.current.attempt).toBe(1);
});

it('自动方式：第一下就落下了，说明点一次就够，不会多点', async () => {
  const { result: hook, rerender } = setup(props({ recognition: emptyBoard(19) }), 'auto');
  act(() => hook.current.setEnabled(true));
  await advance(0);
  rerender(props({ recognition: stoneAt('black') }));
  await advance(0);
  expect(hook.current.steps).toBe(1);
  invoke.mockClear();
  rerender(props({ board: stoneAt('black'), side: 'black', bestMove: { x: 9, y: 9 }, recognition: stoneAt('black') }));
  await advance(TAP_GAP_MS * 3);
  expect(invoke).toHaveBeenCalledTimes(1);
});
