/**
 * 自动落子：轮到我方时，按分析给出的最佳落点在设备上点一下，然后重新识别画面，
 * 确认那颗子真的落下了才算一步；没落下会自动重试，几轮都不行才停下并说明原因。
 * 最佳着法是虚着时不点（游戏里的「虚着」按钮位置未知），只提示，等用户自己处理。
 *
 * 只在「棋盘与最近一次识别一致、轮到我方、分析已出结果」时出手。
 * 点击失败（缺权限等）、落点被占、设备断开、重试用完都会关闭自动落子。
 */
import { useEffect, useRef, useState } from 'react';

import { messageOf } from '@/lib/errors';
import { indexOf, opposite, samePlacement, type Board, type Side } from './board';
import { pointCenter } from './grid';
import type { ExtensionSdk, Point } from './sdk';
import type { TapMode } from './tap-mode';
import type { DeviceSync } from './use-device-sync';
import type { GoController } from './use-go';

/** 每一轮：点一下，然后最多等这么久看那颗子有没有出现。 */
export const ROUNDS = [{ wait: 4000 }, { wait: 3000 }, { wait: 3000 }] as const;
/** 画面变成了别的样子（落子动画中途、对手抢着走）时再多等一会儿。 */
export const GRACE_MS = 3000;
/** 点两下时两下之间的间隔。 */
export const TAP_GAP_MS = 350;
/** 「自动」方式下，第一下点完等这么久还没落下，就再点一下确认（有的游戏要点两下）。 */
export const PROBE_MS = 1500;
/** 点击通道忙（上一次点击还没结束）时的重试次数与间隔。 */
export const BUSY_RETRIES = 3;
export const BUSY_DELAY_MS = 400;

export type AutoplayPhase = 'idle' | 'moving' | 'verifying';

type Landing = 'landed' | 'timeout' | 'cancelled';

interface Pending {
  point: Point;
  side: Side;
  /** 落子前的棋盘：画面变得和它不一样又不是我们的子时，说明局面变了。 */
  before: Board;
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

function landed(board: Board, pending: Pending, size: number): boolean {
  return board[indexOf(pending.point, size)] === pending.side;
}

export function useAutoplay(sdk: ExtensionSdk, go: GoController, device: DeviceSync, tapMode: TapMode = 'auto') {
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
    /** 「自动」方式下学到的：这个游戏要点两下才落子。 */
    twoTaps: false,
    alive: true,
  });
  const latest = useRef({ enabled, go, device, tapMode });

  useEffect(() => {
    latest.current = { enabled, go, device, tapMode };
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

  /** 等画面出现「那颗子落下了」；`ms` 内没出现返回 timeout。 */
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
      const board = latest.current.device.recognition;
      if (board && rt.pending && landed(board, rt.pending, latest.current.go.size)) finish('landed');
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
    const { go: controller, device: sync } = latest.current;
    const move = controller.bestMove;
    if (!sync.activeCalibration || !move || move === 'pass') return;
    const { board, side } = controller.position;
    const size = controller.size;
    if (board[indexOf(move, size)] !== null) return stop('推荐落点已经有棋子，已停止自动落子');
    rt.attempted = controller.key;
    rt.moving = true;
    rt.pending = { point: move, side, before: board };
    const active = (): boolean => rt.alive && latest.current.enabled;
    try {
      for (const [index, round] of ROUNDS.entries()) {
        setAttempt(index + 1);
        setPhase('moving');
        // 网格可能在两轮之间被重新识别过，每一轮都取最新的。
        const grid = latest.current.device.activeCalibration;
        if (!grid) return stop('设备画面里没有棋盘，已停止自动落子');
        const mode = latest.current.tapMode;
        const double = mode === 'two' || (mode === 'auto' && rt.twoTaps);
        await tap(pointCenter(grid, move));
        if (double) {
          await sleep(TAP_GAP_MS);
          if (!active()) return;
          await tap(pointCenter(grid, move));
        }
        if (!active()) return;
        setPhase('verifying');
        // 「自动」方式第一下：等得短一点，没落下就马上再点一下确认。
        const probing = mode === 'auto' && !rt.twoTaps && index === 0;
        const outcome = await waitForLanding(probing ? Math.min(round.wait, PROBE_MS) : round.wait);
        if (outcome === 'cancelled' || !active()) return;
        if (outcome === 'landed') {
          // 第二轮单点才落下：这个游戏要点两下，之后直接点两下。
          if (mode === 'auto' && index >= 1 && !double) rt.twoTaps = true;
          return succeed();
        }
        // 没落下：落点被对方占了（对手抢先走了）就别再点，等新局面重新分析；
        // 画面和落子前不一样（动画中途或对手已经走了）先再等一会儿。
        const seen = latest.current.device.recognition;
        if (seen && seen[indexOf(move, size)] === opposite(side)) return replan();
        if (seen && !samePlacement(seen, board)) {
          const grace = await waitForLanding(GRACE_MS);
          if (grace === 'cancelled' || !active()) return;
          if (grace === 'landed') return succeed();
          const after = latest.current.device.recognition;
          if (after && !samePlacement(after, board)) return replan();
        }
      }
      stop(`点了 ${ROUNDS.length} 轮都没落下：游戏可能没有接受这一步，已停止自动落子`);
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
    // 外部状态（设备）失效时必须主动关闭自动落子，没有可派生的替代写法。
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (ended) stop('设备已断开，已停止自动落子');
  }, [ended]);

  // 出手：棋盘等于最近一次识别、轮到我方、分析结果就是当前局面。
  const { position, key, bestMove } = go;
  const myTurn = enabled && ready && position.side === device.mySide && device.adoptedKey === key;
  // 虚着不点，只提示：等用户自己处理。
  const passed = myTurn && bestMove === 'pass';
  const shouldPlay = myTurn && bestMove !== null && bestMove !== 'pass';
  useEffect(() => {
    const rt = run.current;
    if (!shouldPlay || rt.moving || rt.pending || rt.attempted === key) return;
    void play();
    // play 通过 latest 读取最新状态。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shouldPlay, key]);

  // 每来一次识别，看看是不是已经落下了。
  const recognition = device.recognition;
  useEffect(() => {
    const rt = run.current;
    if (rt.waiter && rt.pending && recognition && landed(recognition, rt.pending, latest.current.go.size)) {
      rt.waiter.finish('landed');
    }
  }, [recognition]);

  const thinking = enabled && myTurn && go.analysis.status === 'running';
  return { enabled, phase, attempt, steps, error, thinking, myTurn, passed, setEnabled };
}

export type Autoplay = ReturnType<typeof useAutoplay>;
