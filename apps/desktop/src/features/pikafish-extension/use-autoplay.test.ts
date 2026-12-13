import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { calibrationFromCorners } from './device-calibration';
import type { Recognition } from './board-diff';
import { applyMove } from './moves';
import { formatFen, parseUci, startPosition } from './position';
import type { AnalysisResult, ExtensionSdk } from './sdk';
import { ATTEMPTS, BUSY_DELAY_MS, GRACE_MS, TAP_GAP_MS, useAutoplay } from './use-autoplay';
import type { DeviceSync } from './use-device-sync';
import type { PikafishController } from './use-pikafish';
import type { Position } from './types';

const calibration = calibrationFromCorners({ x: 40, y: 40 }, { x: 360, y: 400 }, false);
const frame = { frameId: 'f', width: 400, height: 440, imageBase64: '' };
const dev = { id: 'dev', name: 'Phone' };
let invoke: ReturnType<typeof vi.fn>;
let sdk: ExtensionSdk;
let setAuto: ReturnType<typeof vi.fn>;

function result(position: Position, bestMove: string): AnalysisResult {
  return {
    fen: formatFen(position),
    bestMove,
    depth: 10,
    seldepth: 10,
    nodes: 1,
    nps: 1,
    timeMs: 1,
    score: { type: 'cp', value: 10 },
    lines: [],
    engine: { name: 'x' },
  };
}

function props(over: { position?: Position; bestMove?: string; adoptedFen?: string | null; recognition?: Recognition | null; ready?: boolean } = {}) {
  const position = over.position ?? startPosition();
  const pikafish = {
    position,
    fen: formatFen(position),
    analysis: { status: 'done', result: result(position, over.bestMove ?? 'h2e2'), error: '' },
  } as unknown as PikafishController;
  const ready = over.ready ?? true;
  const device = {
    device: ready ? dev : null,
    activeCalibration: ready ? calibration : null,
    frame,
    recognition: over.recognition ?? null,
    adoptedFen: over.adoptedFen === undefined ? formatFen(position) : over.adoptedFen,
    setAuto,
  } as unknown as DeviceSync;
  return { pikafish, device };
}

function setup(initial = props()) {
  return renderHook((value: ReturnType<typeof props>) => useAutoplay(sdk, value.pikafish, value.device), {
    initialProps: initial,
  });
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  setAuto = vi.fn();
  invoke = vi.fn(() => Promise.resolve({ tapped: true }));
  sdk = { context: { device: dev }, invoke: invoke as ExtensionSdk['invoke'], onContextChanged: () => () => undefined };
});

afterEach(() => vi.useRealTimers());

it('还没认出棋盘（没有网格）时可以先开启，只是等着，不点也不停', async () => {
  const waiting = props();
  const { result: hook } = setup({ ...waiting, device: { ...waiting.device, activeCalibration: null } });
  act(() => hook.current.setEnabled(true));
  await advance(TAP_GAP_MS + 5);
  expect(hook.current.enabled).toBe(true);
  expect(hook.current.error).toBe('');
  expect(invoke).not.toHaveBeenCalled();
});
it('没有设备时不能开启自动走棋', () => {
  const { result: hook } = setup(props({ ready: false }));
  act(() => hook.current.setEnabled(true));
  expect(hook.current.enabled).toBe(false);
  expect(hook.current.error).toBe('先选择并连接设备');
  expect(invoke).not.toHaveBeenCalled();
});

it('轮到我方：依次点起点和终点，画面出现预期局面后计一步', async () => {
  const { result: hook, rerender } = setup();
  act(() => hook.current.setEnabled(true));
  expect(setAuto).toHaveBeenCalledWith(true);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenLastCalledWith('device.tap', { deviceId: 'dev', x: 0.8, y: 320 / 440 });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(TAP_GAP_MS + 5);
  });
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(invoke).toHaveBeenLastCalledWith('device.tap', { deviceId: 'dev', x: 0.5, y: 320 / 440 });
  expect(hook.current.phase).toBe('verifying');

  const expected = applyMove(startPosition(), parseUci('h2e2')).board;
  rerender(props({ recognition: { board: expected, scores: [], unsure: [] } }));
  await advance(0);
  expect(hook.current.steps).toBe(1);
  expect(hook.current.phase).toBe('idle');
  expect(hook.current.enabled).toBe(true);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ATTEMPTS[0].wait + 100);
  });
  expect(hook.current.enabled).toBe(true);
});

const original = startPosition();
const landedPosition = applyMove(original, parseUci('h2e2'));
const fresh = (board: Position['board']) => ({ board, scores: [], unsure: [] });

it('对手立刻应了一步也算走成：起点空了、终点有子即可，不要求画面正好等于预期', async () => {
  const { result: hook, rerender } = setup(props({ recognition: fresh(original.board) }));
  act(() => hook.current.setEnabled(true));
  await advance(TAP_GAP_MS + 5);
  expect(hook.current.phase).toBe('verifying');
  const replied = applyMove(landedPosition, parseUci('h9g7'));
  rerender(props({ recognition: fresh(replied.board) }));
  await advance(0);
  expect(hook.current.steps).toBe(1);
  expect(hook.current.enabled).toBe(true);
  expect(invoke).toHaveBeenCalledTimes(2);
});

it('没走成会自动重试：画面还是原样就补点终点，补点之后走成了就计一步', async () => {
  const { result: hook, rerender } = setup(props({ recognition: fresh(original.board) }));
  act(() => hook.current.setEnabled(true));
  await advance(TAP_GAP_MS + 5);
  expect(invoke).toHaveBeenCalledTimes(2);
  // 第一轮的等待用完，画面没变 → 第二轮只补点终点。
  await advance(ATTEMPTS[0].wait + 5);
  expect(hook.current.enabled).toBe(true);
  expect(hook.current.attempt).toBe(2);
  expect(invoke).toHaveBeenCalledTimes(3);
  expect(invoke).toHaveBeenLastCalledWith('device.tap', { deviceId: 'dev', x: 0.5, y: 320 / 440 });
  rerender(props({ recognition: fresh(landedPosition.board) }));
  await advance(0);
  expect(hook.current.steps).toBe(1);
  expect(hook.current.attempt).toBe(1);
  expect(hook.current.enabled).toBe(true);
});

it('重试用完还是没走成：停止并说明游戏没有接受这一步', async () => {
  const { result: hook } = setup(props({ recognition: fresh(original.board) }));
  act(() => hook.current.setEnabled(true));
  await advance(TAP_GAP_MS + 5);
  await advance(ATTEMPTS[0].wait + 5);
  await advance(ATTEMPTS[1].wait + 5);
  expect(hook.current.enabled).toBe(true);
  await advance(TAP_GAP_MS + 5);
  await advance(ATTEMPTS[2].wait + 5);
  expect(hook.current.enabled).toBe(false);
  expect(hook.current.error).toContain('都没走成');
  // 完整两下 + 补点一下 + 完整两下。
  expect(invoke).toHaveBeenCalledTimes(5);
});

it('点击通道忙是暂时的：稍等重试，不会因此停掉自动走棋', async () => {
  invoke
    .mockRejectedValueOnce(new Error('Extension device input is busy'))
    .mockResolvedValue({ tapped: true });
  const { result: hook } = setup(props({ recognition: fresh(original.board) }));
  act(() => hook.current.setEnabled(true));
  await advance(BUSY_DELAY_MS + TAP_GAP_MS + 20);
  expect(hook.current.enabled).toBe(true);
  expect(hook.current.error).toBe('');
  expect(invoke).toHaveBeenCalledTimes(3);
});

it('画面变成了和预期都不一样的局面（先等动画，仍不一致）：这一步作废，不再盲目点击，也不关自动走棋', async () => {
  const odd = original.board.slice();
  odd[0] = null;
  const { result: hook } = setup(props({ recognition: fresh(odd) }));
  act(() => hook.current.setEnabled(true));
  await advance(TAP_GAP_MS + 5);
  await advance(ATTEMPTS[0].wait + 5);
  expect(hook.current.enabled).toBe(true);
  await advance(GRACE_MS + 5);
  expect(hook.current.enabled).toBe(true);
  expect(hook.current.error).toBe('');
  expect(hook.current.phase).toBe('idle');
  expect(invoke).toHaveBeenCalledTimes(2);
});
it('推荐着法不合法时一次都不点', async () => {
  const { result: hook } = setup(props({ bestMove: 'a0a5' }));
  act(() => hook.current.setEnabled(true));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(TAP_GAP_MS + 5);
  });
  expect(invoke).not.toHaveBeenCalled();
  expect(hook.current.enabled).toBe(false);
  expect(hook.current.error).toContain('不合法');
});

it('对手回合、或虚拟棋盘与识别结果不一致时不出手', async () => {
  const black: Position = { ...startPosition(), side: 'black' };
  const waiting = setup(props({ position: black, bestMove: 'h9g7' }));
  act(() => waiting.result.current.setEnabled(true));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(TAP_GAP_MS + 5);
  });
  expect(invoke).not.toHaveBeenCalled();
  expect(waiting.result.current.myTurn).toBe(false);

  const stale = setup(props({ adoptedFen: 'other' }));
  act(() => stale.result.current.setEnabled(true));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(TAP_GAP_MS + 5);
  });
  expect(invoke).not.toHaveBeenCalled();
});

it('点击失败（例如缺权限）时关闭自动走棋并提示更新扩展', async () => {
  invoke.mockRejectedValue(new Error('Extension permission denied'));
  const { result: hook } = setup();
  act(() => hook.current.setEnabled(true));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(hook.current.enabled).toBe(false);
  expect(hook.current.error).toBe('扩展缺少 device.input 权限，请更新扩展');
});

it('自动走棋中设备断开就停止；还没认出棋盘时只是等着', () => {
  const { result: hook, rerender } = setup(props({ position: { ...startPosition(), side: 'black' } }));
  act(() => hook.current.setEnabled(true));
  expect(hook.current.enabled).toBe(true);
  rerender(props({ position: { ...startPosition(), side: 'black' }, ready: false }));
  expect(hook.current.enabled).toBe(false);
  expect(hook.current.error).toContain('设备已断开');
});
