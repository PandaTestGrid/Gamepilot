/**
 * 自动出牌：轮到我方时，按 DouZero 的建议在设备上先逐张点选手牌、再点「出牌」（要不出就点「不出」），
 * 然后看识别结果确认这手牌真的打出去了才算一步；没生效会只重点一次按钮，仍不行就停下并说明原因。
 *
 * 只在「有牌局、没结束、轮到我方、识别不忙、没有正在进行的出牌」时出手；同一个牌局状态只分析一次
 * （分析失败最多再试几次）。出手前后牌桌变了（对手/回合/手牌不一样）会放弃这一步（replan），不关自动出牌。
 */
import { useEffect, useRef, useState } from 'react';

import { messageOf } from '@/lib/errors';
import { landing, planCardTaps, snapshot, stateKey, tableKey, type Landing, type Snapshot } from './autoplay-plan';
import { buttonNames, type ButtonId, type ExtensionSdk, type Point } from './sdk';
import type { useAssistant } from './use-assistant';

/** 逐张点牌之间的间隔。 */
export const TAP_GAP_MS = 150;
/** 点完最后一张牌到点「出牌」之间的间隔（等选中动画结束）。 */
export const PLAY_DELAY_MS = 250;
/** 点完按钮后，最多等这么久看这手牌有没有打出去。 */
export const LANDING_MS = 4000;
/** 没生效时只重点按钮的次数。 */
export const RETRIES = 1;
/** 「不出」在画面上没有可核对的变化：等这么久没看到牌局变化，就按已经不出处理。 */
export const PASS_SETTLE_MS = 1500;
/** 点击通道忙（上一次点击还没结束）时的重试次数与间隔。 */
export const BUSY_RETRIES = 3;
export const BUSY_DELAY_MS = 400;
/** 同一个牌局状态分析失败时最多尝试的次数与间隔。 */
export const ANALYZE_TRIES = 3;
export const ANALYZE_RETRY_MS = 1500;
/** 识别被暂停（切走窗口、截图失败）后自动恢复的间隔与最多次数。 */
export const RESUME_MS = 1000;
export const RESUMES = 3;

export type AutoplayPhase = 'idle' | 'analysing' | 'selecting' | 'playing' | 'verifying';

/** 自动出牌从 useAssistant 里用到的那部分。 */
export type AutoplayAssistant = Pick<
  ReturnType<typeof useAssistant>,
  | 'device'
  | 'settings'
  | 'frame'
  | 'latest'
  | 'game'
  | 'running'
  | 'busy'
  | 'error'
  | 'advice'
  | 'adviceBusy'
  | 'analyze'
  | 'toggle'
> &
  Partial<Pick<ReturnType<typeof useAssistant>, 'manual'>>;

type Outcome = Landing | 'timeout' | 'cancelled';

interface Job {
  key: string;
  action: number[];
  before: Snapshot;
}

interface Waiter {
  finish: (result: Outcome) => void;
  check: () => void;
}

const STOPPED = '，已停止自动出牌';

function friendly(cause: unknown): string {
  const message = messageOf(cause);
  return /permission denied/i.test(message) ? '扩展缺少 device.input 权限，请更新扩展' : `${message}${STOPPED}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const unit = (value: number): number => Math.min(1, Math.max(0, value));

function missingButton(buttons: Partial<Record<ButtonId, Point>> | undefined, id: ButtonId): string {
  return buttons?.[id] ? '' : `先校准${buttonNames[id]}按钮`;
}

export function useAutoplay(sdk: ExtensionSdk, assistant: AutoplayAssistant, tapDelayMs: number = TAP_GAP_MS) {
  const [enabled, setEnabledState] = useState(false);
  const [phase, setPhase] = useState<AutoplayPhase>('idle');
  const [attempt, setAttempt] = useState(1);
  const [steps, setSteps] = useState(0);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [resumeTick, setResumeTick] = useState(0);
  const run = useRef({
    job: null as Job | null,
    waiter: null as Waiter | null,
    attempted: null as string | null,
    analysing: false,
    tries: { key: '', count: 0, at: 0 },
    resumes: 0,
    retryTimer: undefined as ReturnType<typeof setTimeout> | undefined,
    alive: true,
  });
  const latest = useRef({ enabled, assistant, tapDelayMs });

  useEffect(() => {
    latest.current = { enabled, assistant, tapDelayMs };
  });

  useEffect(() => {
    const rt = run.current;
    rt.alive = true;
    return () => {
      rt.alive = false;
      clearTimeout(rt.retryTimer);
      rt.job = null;
      rt.waiter?.finish('cancelled');
    };
  }, []);

  function stop(message = ''): void {
    const rt = run.current;
    clearTimeout(rt.retryTimer);
    rt.job = null;
    rt.attempted = null;
    rt.waiter?.finish('cancelled');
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
    const rt = run.current;
    if (!assistant.device) return stop('先选择并连接设备');
    const missing = missingButton(assistant.settings.buttons, 'play');
    if (missing) return stop(missing);
    setError('');
    setSteps(0);
    rt.attempted = null;
    rt.tries = { key: '', count: 0, at: 0 };
    rt.resumes = 0;
    setEnabledState(true);
    // 看牌局变化、确认出牌都靠持续识别。
    if (!assistant.running) assistant.toggle();
  }

  async function tap(point: Point): Promise<void> {
    const device = latest.current.assistant.device;
    if (!device) throw Error('设备已断开');
    const payload = { deviceId: device.id, x: unit(point.x), y: unit(point.y) };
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

  /** 这一步当前的画面判断：打出去了 / 牌桌变了 / 还看不出来。 */
  function look(job: Job): Landing | null {
    const { assistant: current } = latest.current;
    return current.game ? landing(job.before, job.action, current.latest, current.game) : null;
  }

  /** 等画面出现「这手牌打出去了」；`ms` 内没有结果返回 timeout，牌桌变了返回 changed。 */
  function waitForLanding(job: Job, ms: number): Promise<Outcome> {
    const rt = run.current;
    return new Promise((resolve) => {
      const finish = (result: Outcome): void => {
        clearTimeout(timer);
        if (rt.waiter?.finish === finish) rt.waiter = null;
        resolve(result);
      };
      const check = (): void => {
        const seen = look(job);
        if (seen) finish(seen);
      };
      const timer = setTimeout(() => finish('timeout'), ms);
      rt.waiter = { finish, check };
      check();
    });
  }

  function succeed(): void {
    const rt = run.current;
    rt.job = null;
    rt.resumes = 0;
    setSteps((count) => count + 1);
    setPhase('idle');
    setAttempt(1);
  }

  /**
   * 对手抢先走了、牌桌在我们出手前后变了：这一步作废，但不关自动出牌——
   * 等下一次识别到新局面，再重新分析、重新出手。
   */
  function replan(): void {
    run.current.job = null;
    setPhase('idle');
    setAttempt(1);
  }

  async function play(advice: { action: number[] }, key: string): Promise<void> {
    const rt = run.current;
    const { assistant: now } = latest.current;
    const game = now.game;
    if (!game) return;
    const action = advice.action.slice();
    const pass = action.length === 0;
    const buttons = now.settings.buttons;
    const missing = missingButton(buttons, pass ? 'pass' : 'play');
    const button = pass ? buttons?.pass : buttons?.play;
    if (missing || !button) return stop(missing);
    let taps: Point[] = [];
    if (!pass) {
      const plan = planCardTaps(now.frame?.detections, action, 'hand', now.frame ?? undefined);
      if (!plan.ok) return stop(`找不到要出的牌${STOPPED}`);
      taps = plan.taps;
    }
    const job: Job = { key, action, before: snapshot(now.latest, game) };
    rt.attempted = key;
    rt.job = job;
    const active = (): boolean => rt.alive && rt.job === job && latest.current.enabled;
    // 牌桌已经不是出手时的样子（且不是我们打出去的）：放弃，不再点。
    const moved = (): boolean => {
      const { game: current } = latest.current.assistant;
      return !current || tableKey(current) !== job.before.table;
    };
    try {
      setAttempt(1);
      setPhase('selecting');
      // 点牌会切换选中状态：每张牌只点一次。
      for (const point of taps) {
        if (moved()) return replan();
        await tap(point);
        await sleep(latest.current.tapDelayMs);
        if (!active()) return;
      }
      if (!pass) {
        setPhase('playing');
        await sleep(PLAY_DELAY_MS);
        if (!active()) return;
      }
      if (moved()) return replan();
      setPhase('playing');
      await tap(button);
      if (!active()) return;
      setPhase('verifying');
      if (pass) {
        // 「不出」没有可以核对的牌面变化：看到牌局变了就算；等不到就自己记一次不出。
        const outcome = await waitForLanding(job, PASS_SETTLE_MS);
        if (outcome === 'cancelled' || !active()) return;
        if (outcome === 'changed') return replan();
        if (outcome === 'timeout') latest.current.assistant.manual?.('self', [], true);
        return succeed();
      }
      for (let round = 0; round <= RETRIES; round += 1) {
        if (round > 0) {
          // 牌已经选中了：只重点按钮，不能再点牌。
          setAttempt(round + 1);
          setPhase('playing');
          await tap(button);
          if (!active()) return;
          setPhase('verifying');
        }
        const outcome = await waitForLanding(job, LANDING_MS);
        if (outcome === 'cancelled' || !active()) return;
        if (outcome === 'landed') return succeed();
        if (outcome === 'changed') return replan();
      }
      stop(`出牌没有生效${STOPPED}`);
    } catch (cause) {
      if (rt.alive && rt.job === job) stop(friendly(cause));
    } finally {
      if (rt.job === job) rt.job = null;
    }
  }

  async function analyse(key: string): Promise<void> {
    const rt = run.current;
    if (rt.analysing || rt.job) return;
    if (rt.tries.key !== key) rt.tries = { key, count: 0, at: 0 };
    const tries = rt.tries;
    if (tries.count >= ANALYZE_TRIES) {
      return stop(`${latest.current.assistant.error || '分析失败'}${STOPPED}`);
    }
    if (tries.count > 0 && Date.now() - tries.at < ANALYZE_RETRY_MS) return;
    tries.count += 1;
    tries.at = Date.now();
    rt.analysing = true;
    setPhase('analysing');
    try {
      await latest.current.assistant.analyze();
    } catch (cause) {
      if (rt.alive) stop(friendly(cause));
    } finally {
      rt.analysing = false;
      if (rt.alive) {
        setPhase((value) => (value === 'analysing' ? 'idle' : value));
        // 没拿到建议时过一会儿再来一次（画面过期等暂时问题）；拿到了就不会再触发。
        clearTimeout(rt.retryTimer);
        rt.retryTimer = setTimeout(() => setRetry((value) => value + 1), ANALYZE_RETRY_MS);
      }
    }
  }

  const { game, advice, device, running } = assistant;
  const myTurn = enabled && !!game && !game.over && game.turn === 'self';
  const key = game ? stateKey(game) : '';
  const quiet = !assistant.busy && !assistant.adviceBusy;

  // 设备没了就停。
  const ended = enabled && !device;
  useEffect(() => {
    // 外部状态（设备）失效时必须主动关闭自动出牌，没有可派生的替代写法。
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (ended) stop('设备已断开，已停止自动出牌');
  }, [ended]);

  // 识别被暂停了就恢复；连续几次都起不来就停下。
  const stalled = enabled && !running;
  useEffect(() => {
    if (!stalled) return;
    const timer = setTimeout(() => {
      const rt = run.current;
      const now = latest.current.assistant;
      if (!latest.current.enabled || now.running || document.hidden) return;
      if (rt.resumes >= RESUMES) return stop(`${now.error || '识别已暂停'}${STOPPED}`);
      rt.resumes += 1;
      now.toggle();
      // 恢复没成功（识别仍是停的）时再来一轮。
      setResumeTick((value) => value + 1);
    }, RESUME_MS);
    return () => clearTimeout(timer);
  }, [stalled, resumeTick]);

  // 分析：轮到我方、识别安静、还没有建议时，每个牌局状态分析一次（失败最多再试几次）。
  const analyseKey = myTurn && quiet && advice === null && phase === 'idle' ? key : null;
  useEffect(() => {
    if (analyseKey === null) return;
    void analyse(analyseKey);
    // analyse 通过 latest 读取最新状态。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [analyseKey, retry]);

  // 出手：建议就是当前牌局状态的，且这个状态还没出过。
  const shouldPlay = myTurn && advice !== null;
  useEffect(() => {
    const rt = run.current;
    if (!shouldPlay || !advice || rt.job || rt.attempted === key) return;
    void play(advice, key);
    // play 通过 latest 读取最新状态。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shouldPlay, key, advice]);

  // 每来一次识别/牌局更新，看看这手牌是不是已经打出去了。
  const live = assistant.latest;
  useEffect(() => {
    run.current.waiter?.check();
  }, [live, game]);

  const thinking = enabled && myTurn && (phase === 'analysing' || assistant.adviceBusy);
  return { enabled, phase, attempt, steps, error, thinking, myTurn, setEnabled };
}

export type Autoplay = ReturnType<typeof useAutoplay>;
