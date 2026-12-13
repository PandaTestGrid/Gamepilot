/**
 * 自动走棋：轮到我方时，按分析给出的最佳着法在设备上点两下（起点、终点），
 * 然后重新识别画面，确认走成了才算一步；没走成会自动重试，几次都不行才停下并说明原因。
 *
 * 只在「棋盘页与设备画面一致、轮到屏幕下方一方、分析已出结果」时出手。
 * 点击失败（缺权限等）、推荐着法不合法、设备或网格失效、重试用完都会关闭自动走棋。
 */
import { useEffect, useRef, useState } from 'react';

import { messageOf } from '@/lib/errors';
import { squareCenter, type Point } from './device-calibration';
import { samePlacement } from './board-diff';
import { applyMove, isLegal } from './moves';
import { parseUci } from './position';
import type { ExtensionSdk } from './sdk';
import type { Piece } from './types';
import type { DeviceSync } from './use-device-sync';
import type { PikafishController } from './use-pikafish';

/** 起点与终点两次点击之间的间隔：给游戏留出选中棋子、显示落点的时间。 */
export const TAP_GAP_MS = 350;
/**
 * 每一轮的点法与等待时间：
 * 1. 完整点一遍（起点 → 终点）；
 * 2. 只补点终点（第一轮选中了棋子、终点那下没点上时，补这一下就走成了；没选中也无害）；
 * 3. 再完整点一遍。
 */
export const ATTEMPTS = [
  { kind: 'full', wait: 5000 },
  { kind: 'finish', wait: 2500 },
  { kind: 'full', wait: 5000 },
] as const;
/** 画面变成了别的样子（动画中途、对手抢着走）时再多等一会儿。 */
export const GRACE_MS = 3000;
/** 点击通道忙（上一次点击还没结束）时的重试次数与间隔。 */
export const BUSY_RETRIES = 3;
export const BUSY_DELAY_MS = 400;

export type AutoplayPhase = 'idle' | 'moving' | 'verifying';

type Landing = 'landed' | 'timeout' | 'cancelled';

interface Pending {
  /** 走完之后的完整预期棋盘。 */
  expected: (Piece | null)[];
  from: number;
  to: number;
}

function friendly(cause: unknown): string {
  const message = messageOf(cause);
  return /permission denied/i.test(message) ? '扩展缺少 device.input 权限，请更新扩展' : message;
}

function unit(value: number, size: number): number {
  return Math.min(1, Math.max(0, value / size));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 走成了：画面和预期完全一致；或者起点已经空了、终点有棋子。
 * 后一种在对手立刻应了一步时也成立，不会因为「画面又变了」误判失败。
 */
function landed(board: readonly (Piece | null)[], pending: Pending): boolean {
  if (samePlacement(board, pending.expected)) return true;
  return board[pending.from] === null && board[pending.to] !== null;
}

export function useAutoplay(sdk: ExtensionSdk, pikafish: PikafishController, device: DeviceSync) {
  const [enabled, setEnabledState] = useState(false);
  const [phase, setPhase] = useState<AutoplayPhase>('idle');
  const [attempt, setAttempt] = useState(1);
  const [steps, setSteps] = useState(0);
  const [error, setError] = useState('');
  const run = useRef({
    moving: false,
    pending: null as Pending | null,
    waiter: null as { finish: (result: Landing) => void } | null,
    attempted: null as string | null,
    alive: true,
  });
  const latest = useRef({ enabled, pikafish, device });

  useEffect(() => {
    latest.current = { enabled, pikafish, device };
  });

  useEffect(() => {
    const rt = run.current;
    rt.alive = true;
    return () => {
      rt.alive = false;
      rt.waiter?.finish('cancelled');
    };
  }, []);

  function stop(message = ''): void {
    const rt = run.current;
    rt.waiter?.finish('cancelled');
    rt.pending = null;
    rt.attempted = null;
    setEnabledState(false);
    setPhase('idle');
    setAttempt(1);
    setError(message);
  }

  function setEnabled(on: boolean): void {
    if (!on) {
      stop();
      return;
    }
    if (!device.device) return stop('先选择并连接设备');
    setError('');
    setSteps(0);
    setEnabledState(true);
    // 校验与跟对手的棋都靠自动识别。
    device.setAuto(true);
  }

  async function tap(point: Point): Promise<void> {
    const { frame, device: current } = latest.current.device;
    if (!frame || !current) throw Error('设备画面不可用');
    const payload = { deviceId: current.id, x: unit(point.x, frame.width), y: unit(point.y, frame.height) };
    // 上一次点击还没结束（通道忙）是暂时的，稍等再试；其它错误（缺权限、设备断开）直接抛出。
    for (let tries = 0; ; tries += 1) {
      try {
        await sdk.invoke('device.tap', payload);
        return;
      } catch (cause) {
        if (tries >= BUSY_RETRIES || !/busy/i.test(messageOf(cause))) throw cause;
        await sleep(BUSY_DELAY_MS);
      }
    }
  }

  /** 等画面出现「走成了」；`ms` 内没出现返回 timeout。 */
  function waitForLanding(ms: number): Promise<Landing> {
    const rt = run.current;
    return new Promise((resolve) => {
      const finish = (result: Landing): void => {
        clearTimeout(timer);
        if (rt.waiter?.finish === finish) rt.waiter = null;
        resolve(result);
      };
      const timer = setTimeout(() => finish('timeout'), ms);
      rt.waiter = { finish };
      const board = latest.current.device.recognition?.board;
      if (board && rt.pending && landed(board, rt.pending)) finish('landed');
    });
  }

  function succeed(): void {
    const rt = run.current;
    rt.pending = null;
    rt.attempted = null;
    setSteps((count) => count + 1);
    setPhase('idle');
    setAttempt(1);
  }

  /**
   * 对手抢先走了、或画面在我们出手前后变了：这一步作废，但不关自动落子——
   * 等下一次识别到新局面，再重新分析、重新出手。
   */
  function replan(): void {
    run.current.pending = null;
    setPhase('idle');
    setAttempt(1);
  }

  async function play(): Promise<void> {
    const rt = run.current;
    const { pikafish: engine, device: sync } = latest.current;
    const result = engine.analysis.result;
    if (!sync.activeCalibration || !result) return;
    const position = engine.position;
    let move;
    try {
      move = parseUci(result.bestMove);
    } catch {
      return stop('推荐着法无法解析，已停止自动走棋');
    }
    if (!isLegal(position, move)) return stop('推荐着法在当前局面不合法，已停止自动走棋');
    rt.attempted = engine.fen;
    rt.moving = true;
    rt.pending = { expected: applyMove(position, move).board, from: move.from, to: move.to };
    const active = (): boolean => rt.alive && latest.current.enabled;
    try {
      for (const [index, round] of ATTEMPTS.entries()) {
        setAttempt(index + 1);
        setPhase('moving');
        // 网格可能在两轮之间被重新识别过，每一轮都取最新的。
        const grid = latest.current.device.activeCalibration;
        if (!grid) return stop('设备或网格已失效，已停止自动走棋');
        if (round.kind === 'full') {
          await tap(squareCenter(grid, move.from));
          await sleep(TAP_GAP_MS);
          if (!active()) return;
        }
        await tap(squareCenter(grid, move.to));
        if (!active()) return;
        setPhase('verifying');
        const outcome = await waitForLanding(round.wait);
        if (outcome === 'cancelled' || !active()) return;
        if (outcome === 'landed') return succeed();
        // 没走成：画面还是原样（游戏没接受点击）就直接重试；
        // 变成了别的样子（动画中途或对手已经走了）先再等一会儿。
        const board = latest.current.device.recognition?.board;
        if (board && !samePlacement(board, position.board)) {
          const grace = await waitForLanding(GRACE_MS);
          if (grace === 'cancelled' || !active()) return;
          if (grace === 'landed') return succeed();
          const after = latest.current.device.recognition?.board;
          if (after && !samePlacement(after, position.board)) {
            return replan();
          }
        }
      }
      stop(`点了 ${ATTEMPTS.length} 轮都没走成：游戏可能没有接受这一步，已停止自动走棋`);
    } catch (cause) {
      if (rt.alive) stop(friendly(cause));
    } finally {
      rt.moving = false;
    }
  }

  // 设备没了就停；棋盘还没认出来时只是等着，认出来就开始。
  const ready = Boolean(device.device && device.activeCalibration);
  const ended = enabled && !device.device;
  useEffect(() => {
    // 外部状态（设备）失效时必须主动关闭自动走棋，没有可派生的替代写法。
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (ended) stop('设备已断开，已停止自动走棋');
  }, [ended]);

  // 出手：棋盘页等于最近一次识别、轮到屏幕下方一方、分析结果就是当前局面。
  const { analysis, fen, position } = pikafish;
  const bottom = device.activeCalibration?.redOnTop ? 'black' : 'red';
  const result = analysis.status === 'done' ? analysis.result : null;
  const myTurn = enabled && ready && position.side === bottom && device.adoptedFen === fen;
  const shouldPlay = myTurn && result !== null && result.fen === fen;
  useEffect(() => {
    const rt = run.current;
    if (!shouldPlay || rt.moving || rt.pending || rt.attempted === fen) return;
    void play();
    // play 通过 latest 读取最新状态。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shouldPlay, fen]);

  // 每来一次识别，看看是不是已经走成了。
  const recognition = device.recognition;
  useEffect(() => {
    const rt = run.current;
    if (rt.waiter && rt.pending && recognition && landed(recognition.board, rt.pending)) rt.waiter.finish('landed');
  }, [recognition]);

  const thinking = enabled && myTurn && analysis.status === 'running';
  return { enabled, phase, attempt, steps, error, thinking, myTurn, setEnabled };
}

export type Autoplay = ReturnType<typeof useAutoplay>;
