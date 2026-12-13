import { useEffect, useRef, useState } from 'react';
import { gameState } from '../douzero-extension-vendor/game-state';
import {
  ranks,
  type ExtensionSdk,
  type Frame,
  type RecognizerSettings,
  type Settings,
  type RegionId,
  type Seat,
  isClockRegion,
} from './sdk';
import { sanitizeSettings } from './settings';
import { classifierProblem, recognizerOf, sanitizeRecognizer } from './recognizer-settings';
import { recognizeWithClassifier, regionRequests } from './use-assistant-recognition';
import { defaultSeatRegions, seatsForRegions, swapSideSeats } from './seat-regions';
import { messageOf } from '@/lib/errors';
import { adviceReasonText } from './advice-reason';
import { decideStart, isNewDeal, START_STABLE_FRAMES, type StartReading } from './auto-start';
import { reconcileWithScreen } from './auto-reconcile';
import { inferredPassContradicted, revertInferredPass } from './pass-infer';
import { swapGameSides } from './swap-game';
import { catchUpToClock, CLOCK_STABLE_SAMPLES, clockSeat, markedClockSeat } from './clock-turn';

/** 识别结果多久没更新就算过期（过期后会先自动重读画面再给建议）。 */
const EVIDENCE_TTL_MS = 10_000;
/** 点分析时当场连读的帧数（和 game-state 要求的稳定帧数一致）。 */
const SCAN_FRAMES = 3;
/** 闹钟最近这么久内看到过，才用它补记「不要」。 */
const CLOCK_FRESH_MS = 3000;
/** 墙钟时间；放在模块级，避免被当成渲染期里的不纯调用。 */
const now = (): number => Date.now();
export function useAssistant(sdk: ExtensionSdk) {
  const [device, setDevice] = useState(sdk.context.device);
  const [settings, setSettings] = useState<Settings>({
    regions: {},
    seatRegions: { self: 'self', up: 'up', down: 'down' },
  });
  const [frame, setFrame] = useState<Frame | null>(null);
  const [latest, setLatest] = useState<Partial<Record<RegionId, number[]>>>({});
  const [game, setGame] = useState<ReturnType<typeof gameState.createGame> | null>(null);
  const [initialHand, setInitialHand] = useState<number[]>([]);
  /** 点座位选的地主：还没建立牌局时作为「设置牌局」的默认地主。 */
  const [landlordChoice, setLandlordChoice] = useState<Seat | null>(null);
  const [running, setRunning] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [status, setStatus] = useState('');
  const [advice, setAdvice] = useState<{
    action: number[];
    value: number;
    candidates: { action: number[]; value: number }[];
  } | null>(null);
  const [adviceBusy, setAdviceBusy] = useState(false);
  const [bottomConfirmed, setBottomConfirmed] = useState(false);
  const runtime = useRef({
    active: true,
    lifetime: 0,
    refreshEpoch: 0,
    analysis: false,
    revision: 0,
    inflight: false,
    confidenceSaveTimer: undefined as ReturnType<typeof setTimeout> | undefined,
    confidenceScanTimer: undefined as ReturnType<typeof setTimeout> | undefined,
    sequence: 0,
    evidenceAt: 0,
    mismatch: false,
    unknown: false,
    logical: '',
    running: false,
    confirmedBottom: null as { cards: number[]; deviceId: string } | null,
    /** 最近几帧和开局有关的读数（手牌、底牌、上家/下家出牌），自动开局 / 自动换局用。 */
    startBuffer: [] as StartReading[],
    /** 点座位选的地主（和 landlordChoice 同步，给识别流程里的自动开局读）。 */
    landlordChoice: null as Seat | null,
    /** 地主是不是用户亲手点选的（不是按画面推断的）；对调上家下家时点选的地主不动。 */
    landlordClicked: false,
    /** 最近一次推断出的「不要」；之后他的新牌出现就撤销。 */
    inferredPass: null as { seat: Seat; length: number } | null,
    /** 画面上闹钟最近停在哪个座位、连续几次识别都在那里、最近一次看到是什么时候。 */
    clockSeat: null as Seat | null,
    clockStable: 0,
    clockSeenAt: 0,
    /** 已经自动给过建议的决策点（出牌数 + 手牌），同一个决策点只自动算一次。 */
    advisedKey: '',
  });
  const current = useRef({ settings, device, game });
  useEffect(() => {
    current.current = { settings, device, game };
  }, [settings, device, game]);
  function invalidate(): void {
    runtime.current.revision++;
    setAdvice(null);
  }
  function lockedBottom(source: typeof device): number[] | null {
    return source && runtime.current.confirmedBottom?.deviceId === source.id
      ? runtime.current.confirmedBottom.cards
      : null;
  }
  function activeRegionIds(config: Settings, source: typeof device): RegionId[] {
    return (Object.keys(config.regions) as RegionId[]).filter(
      (id) => !isClockRegion(id) && (id !== 'bottom' || !lockedBottom(source)),
    );
  }
  function recognitionProblem(config: Settings, source: typeof device, forceCapture = false): string {
    if (!source) return '请先在 GamePilot 选择已连接设备';
    if (forceCapture || (lockedBottom(source) && !activeRegionIds(config, source).length)) return '';
    const hasCardRegion = Object.keys(config.regions).some((id) => !isClockRegion(id));
    return classifierProblem(config) || (hasCardRegion ? '' : '请先添加识别区域');
  }
  function pause(): void {
    if (runtime.current.running) setStatus('已暂停');
    runtime.current.running = false;
    setRunning(false);
  }
  function cancelConfidenceTimers(): void {
    clearTimeout(runtime.current.confidenceSaveTimer);
    clearTimeout(runtime.current.confidenceScanTimer);
  }
  /**
   * 改座位 ←→ 出牌区绑定。绑定只影响“识别结果落到谁头上”，
   * 因此清掉当前识别结果并让下一轮重新按新绑定推导，不改已确认的牌局历史。
   */
  function setSeatRegions(next: Settings['seatRegions']): void {
    if (!next || JSON.stringify(next) === JSON.stringify(current.current.settings.seatRegions)) return;
    const rt = runtime.current;
    const previous = current.current.settings.seatRegions ?? defaultSeatRegions();
    // 只是上家 ↔ 下家对调：识别不停，已记的牌局跟着对调，不算「配置变更」。
    const swapped = JSON.stringify(next) === JSON.stringify(swapSideSeats(previous));
    if (swapped) {
      invalidate();
      rt.startBuffer = [];
      rt.inferredPass = null;
      const running = current.current.game;
      if (running) acceptGame(swapGameSides(running, !rt.landlordClicked));
      if (!rt.landlordClicked && (rt.landlordChoice === 'up' || rt.landlordChoice === 'down')) {
        rt.landlordChoice = rt.landlordChoice === 'up' ? 'down' : 'up';
        setLandlordChoice(rt.landlordChoice);
      }
    } else {
      pause();
      sourceChanged();
    }
    const settings = { ...current.current.settings, seatRegions: next };
    current.current.settings = settings;
    setSettings(settings);
    setLatest({});
    setFrame((previous) => (previous ? { ...previous, detections: [] } : null));
    setError('');
    void sdk
      .invoke('storage.set', { value: { assistant: settings } })
      .catch((cause) => setError(messageOf(cause)));
  }
  /** 模型 / 阈值变了：旧识别结果作废并（停着时）按新设置重识别当前截图。 */
  function setRecognizer(patch: Partial<RecognizerSettings>): void {
    const base = recognizerOf(current.current.settings);
    const next = sanitizeRecognizer({ ...base, ...patch });
    if (!next || JSON.stringify(next) === JSON.stringify(sanitizeRecognizer(base))) return;
    commitLive({ ...current.current.settings, recognizer: next }, true);
  }
  /** 不需要重新校准的设置变更：延迟保存、清掉旧结果、停着时重新识别当前截图。 */
  function commitLive(next: Settings, quiet: boolean): void {
    cancelConfidenceTimers();
    invalidate();
    const rt = runtime.current;
    const revision = rt.revision;
    current.current.settings = next;
    setSettings(next);
    setError('');
    setFrame((previous) => (previous ? { ...previous, detections: [] } : null));
    const bottom = lockedBottom(current.current.device);
    setLatest(bottom ? { bottom: bottom.slice() } : {});
    rt.confidenceSaveTimer = setTimeout(() => {
      if (!rt.active) return;
      void sdk.invoke('storage.set', { value: { assistant: current.current.settings } }).catch((cause) => {
        if (rt.active) setError(messageOf(cause));
      });
    }, 200);
    const rescan = (): void => {
      if (!rt.active || revision !== rt.revision || rt.running || document.hidden || !frame) return;
      if (quiet && recognitionProblem(current.current.settings, current.current.device)) return;
      if (rt.inflight) {
        rt.confidenceScanTimer = setTimeout(rescan, 50);
        return;
      }
      void sample(false, frame.frameId);
    };
    rt.confidenceScanTimer = setTimeout(rescan, 200);
  }
  function sourceChanged(clearImage = false): void {
    cancelConfidenceTimers();
    pause();
    invalidate();
    runtime.current.mismatch = !!current.current.game;
    setFrame((previous) => (clearImage ? null : previous ? { ...previous, detections: [] } : null));
    if (clearImage) {
      runtime.current.confirmedBottom = null;
      setBottomConfirmed(false);
    }
    const bottom = lockedBottom(current.current.device);
    setLatest(bottom ? { bottom: bottom.slice() } : {});
    runtime.current.evidenceAt = 0;
  }
  function configure(next: Settings): void {
    const boxes = Object.values(next.regions);
    const sanitized = sanitizeSettings(next);
    if (
      !sanitized ||
      Object.keys(sanitized.regions).length !== boxes.length
    ) {
      setError('识别区域无效或超出范围');
      return;
    }
    next = sanitized;
    setError('');
    sourceChanged();
    current.current.settings = next;
    setSettings(next);
    void sdk
      .invoke('storage.set', { value: { assistant: next } })
      .catch((cause) => setError(messageOf(cause)));
  }
  function acceptGame(next: NonNullable<typeof game>): void {
    const logical = JSON.stringify({
      hand: next.hand,
      history: next.history,
      pending: next.pending,
      turn: next.turn,
      bottom: next.bottom,
      over: next.over,
    });
    if (logical !== runtime.current.logical) {
      runtime.current.logical = logical;
      invalidate();
    }
    current.current.game = next;
    setGame(next);
  }
  async function recognizeCurrent(): Promise<void> {
    if (!frame?.frameId || !frame.imageBase64) {
      setError('请先刷新截图');
      return;
    }
    pause();
    await sample(false, frame.frameId);
  }
  async function sample(forceCapture = false, pinnedFrameId?: string): Promise<boolean> {
    const rt = runtime.current;
    if (rt.inflight || !rt.active || document.hidden) return false;
    clearTimeout(rt.confidenceScanTimer);
    const { settings: config, device: source } = current.current;
    const problem = recognitionProblem(config, source, forceCapture);
    if (problem || !source) {
      setError(problem);
      return false;
    }
    const activeIds = activeRegionIds(config, source);
    const bottom = lockedBottom(source);
    if (!forceCapture && bottom && !activeIds.length) {
      setError('');
      setStatus('底牌已确认');
      setLatest({ bottom: bottom.slice() });
      return false;
    }
    const revision = rt.revision;
    rt.inflight = true;
    setBusy(true);
    setError('');
    try {
      const regions = regionRequests(config, activeIds);
      const detect = !forceCapture;
      const recognizer = recognizerOf(config);
      const response: Frame = detect
        ? await recognizeWithClassifier(sdk, config, source.id, regions, pinnedFrameId)
        : ((await sdk.invoke('vision.capture', { deviceId: source.id })) as Frame);
      if (!rt.active || revision !== rt.revision || document.hidden) return false;
      if (
        !response ||
        typeof response.imageBase64 !== 'string' ||
        typeof response.frameId !== 'string' ||
        !Number.isFinite(response.width) ||
        response.width <= 0 ||
        !Number.isFinite(response.height) ||
        response.height <= 0
      )
        throw Error('截图数据无效');
      if (
        pinnedFrameId !== undefined &&
        (response.frameId !== pinnedFrameId ||
          response.imageBase64 !== frame?.imageBase64 ||
          response.width !== frame.width ||
          response.height !== frame.height)
      )
        throw Error('截图已失效，请刷新截图');
      if (!detect) {
        setFrame({ ...response, detections: [] });
        setStatus('截图已刷新');
        return true;
      }
      const detections = response.detections;
      if (
        !Array.isArray(detections) ||
        detections.some(
          (item) =>
            !item ||
            typeof item.label !== 'string' ||
            !Number.isFinite(item.confidence) ||
            item.confidence < recognizer.minConfidence ||
            item.confidence > 1 ||
            !activeIds.includes(item.regionId) ||
            !item.box ||
            !Object.values(item.box).every(Number.isFinite) ||
            item.box.x < 0 ||
            item.box.y < 0 ||
            item.box.width <= 0 ||
            item.box.height <= 0 ||
            item.box.x + item.box.width > response.width ||
            item.box.y + item.box.height > response.height,
        )
      ) {
        rt.unknown = true;
        setError('检测框、置信度或区域无效');
        invalidate();
        throw Error('检测框、置信度或区域无效');
      }
      setFrame(response);
      const observed: Partial<Record<RegionId, number[]>> = {};
      for (const id of activeIds) observed[id] = [];
      const unknown: string[] = [];
      for (const detection of detections) {
        const rank = gameState.parseRank(detection.label);
        if (rank !== null && ranks.includes(rank)) observed[detection.regionId]?.push(rank);
        else unknown.push(detection.label);
      }
      setLatest(bottom ? { ...observed, bottom: bottom.slice() } : observed);
      if (
        response.ambiguous !== undefined &&
        (!Number.isInteger(response.ambiguous) || response.ambiguous < 0)
      )
        throw Error('识别歧义计数无效');
      rt.unknown = unknown.length > 0 || (response.ambiguous ?? 0) > 0;
      if ((response.ambiguous ?? 0) > 0) {
        const message = '有牌点识别不明确，请调整置信度或间隔阈值';
        setError(message);
        invalidate();
        throw Error(message);
      }
      if (unknown.length) {
        setError(`未映射标签：${[...new Set(unknown)].join('、')}`);
        invalidate();
        throw Error(`未映射标签：${[...new Set(unknown)].join('、')}`);
      }
      if (pinnedFrameId === undefined) {
        // 自动开局 / 自动换局：不需要「设置牌局」，按画面连续几帧稳定的手牌 + 底牌（+ 谁先出牌）决定。
        const seen = seatsForRegions(current.current.settings.seatRegions ?? defaultSeatRegions(), observed);
        rt.startBuffer = [
          ...rt.startBuffer,
          { hand: observed.hand, bottom: observed.bottom, up: seen.up, down: seen.down },
        ].slice(-START_STABLE_FRAMES);
        const running = current.current.game;
        if (running && isNewDeal(running, rt.startBuffer)) newGame(true);
        if (!current.current.game) {
          const start = decideStart(rt.startBuffer, rt.landlordChoice);
          if (start) {
            try {
              deal(start, false);
              rt.startBuffer = [];
              setLandlordChoice(start.landlord);
              rt.landlordChoice = start.landlord;
            } catch {
              // 读到的牌不是一副合法的开局牌（认错了）：继续等后面的帧。
            }
          }
        }
      }
      if (pinnedFrameId === undefined && current.current.game) {
        // 每次识别都算一次观察，画面没变也算：牌在桌上连续几次读数一致，就是这家出完了（动画中读数会变，不会误记）。
        // 画面标识只用来区分同一次截图，不再拿它挡掉「没变化」的读数，否则静止的画面永远攒不够稳定次数。
        const regions = seatsForRegions(current.current.settings.seatRegions ?? defaultSeatRegions(), observed);
        let next = gameState.observe(current.current.game, { frameId: ++rt.sequence, timestamp: now(), regions });
        // 刚推断的「不要」被他随后出现的新牌推翻了：撤销那次过牌，让他的出牌正常记入。
        if (rt.inferredPass && inferredPassContradicted(next, rt.inferredPass)) {
          next = revertInferredPass(next, rt.inferredPass);
          rt.inferredPass = null;
        }
        next = reconcileWithScreen(next);
        // 闹钟：它停在哪个座位就是轮到谁。它离开某人说明那人动完了，没出牌的就是不要，牌局追上闹钟。
        const clock = response.turnClock;
        if (clock) {
          const bound = current.current.settings.seatRegions ?? defaultSeatRegions();
          // 用户标了闹钟区域：区域 id 直接对应座位；没标用内置窗口，左右按出牌区框的位置换算。
          const seat =
            clock.source === 'regions'
              ? markedClockSeat(clock.seat, bound)
              : clockSeat(clock.seat as 'self' | 'left' | 'right', current.current.settings.regions, bound);
          rt.clockStable = rt.clockSeat === seat ? rt.clockStable + 1 : 1;
          rt.clockSeat = seat;
          rt.clockSeenAt = now();
        }
        const clockFresh = rt.clockSeat !== null && now() - rt.clockSeenAt < CLOCK_FRESH_MS;
        if (clockFresh && rt.clockSeat && rt.clockStable >= CLOCK_STABLE_SAMPLES) {
          const caught = catchUpToClock(next, rt.clockSeat, regions);
          if (caught) {
            const last = caught.history[caught.history.length - 1]!;
            rt.inferredPass = { seat: last.seat, length: caught.history.length };
            next = caught;
          }
        }
        acceptGame(next);
      }      // 刚读过当前画面（有没有牌局都算）：分析前不需要再重读。
      if (pinnedFrameId === undefined) rt.evidenceAt = now();
      setStatus(rt.running ? '识别中' : '识别完成');
      return true;
    } catch (cause) {
      if (rt.active && revision === rt.revision) {
        setError(messageOf(cause));
        rt.unknown = true;
        invalidate();
        pause();
      }
    } finally {
      rt.inflight = false;
      if (rt.active) setBusy(false);
    }
    return false;
  }
  useEffect(() => {
    const instance = runtime.current;
    instance.active = true;
    const lifetime = ++runtime.current.lifetime,
      initialRevision = runtime.current.revision;
    void sdk
      .invoke('storage.get')
      .then((value) => {
        if (
          !runtime.current.active ||
          lifetime !== runtime.current.lifetime ||
          initialRevision !== runtime.current.revision
        )
          return;
        const saved = sanitizeSettings((value as { value?: { assistant?: unknown } })?.value?.assistant);
        if (saved) {
          current.current.settings = saved;
          setSettings(saved);
        }
      })
      .catch((cause) => {
        if (runtime.current.active && lifetime === runtime.current.lifetime) setError(messageOf(cause));
      });
    const stop = sdk.onContextChanged((context) => {
      if (!runtime.current.active) return;
      if (context.device?.id !== current.current.device?.id) {
        sourceChanged(true);
            current.current.device = context.device;
        setDevice(context.device);
        setStatus(context.device ? '设备已切换，请确认牌局' : '未选择设备');
      }
    });
    const visibility = (): void => {
      if (document.hidden) {
        pause();
        invalidate();
        setStatus('已暂停');
      }
    };
    document.addEventListener('visibilitychange', visibility);
    return () => {
      cancelConfidenceTimers();
      instance.active = false;
      instance.running = false;
      instance.revision++;
      stop();
      document.removeEventListener('visibilitychange', visibility);
    };
    // The SDK is one immutable document-scoped bridge; mutable live values are kept in current.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sdk]);
  useEffect(() => {
    if (!running) return;
    let canceled = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async (): Promise<void> => {
      const started = performance.now();
      await sample();
      const delay = Math.max(50, 250 - (performance.now() - started));
      if (!canceled && runtime.current.running) timer = setTimeout(() => void tick(), delay);
    };
    void tick();
    return () => {
      canceled = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running]);
  function toggle(): void {
    if (running) {
      pause();
      return;
    }
    const problem = recognitionProblem(current.current.settings, current.current.device);
    if (problem) {
      setError(problem);
      return;
    }
    if (
      lockedBottom(current.current.device) &&
      !activeRegionIds(current.current.settings, current.current.device).length
    ) {
      setError('');
      setStatus('底牌已确认');
      return;
    }
    setError('');
    runtime.current.running = true;
    setStatus('识别中');
    setRunning(true);
  }
  function deal(
    config: {
      landlord: Seat;
      initialHand: number[];
      bottom: number[];
      history?: { seat: Seat; cards: number[] }[];
    },
    correction: boolean,
  ): void {
    const next = correction && game ? gameState.correct(game, config) : gameState.createGame(config);
    invalidate();
    runtime.current.confirmedBottom =
      next.bottom.length === 3 && current.current.device
        ? { cards: next.bottom.slice(), deviceId: current.current.device.id }
        : null;
    setBottomConfirmed(Boolean(runtime.current.confirmedBottom));
    setLatest((previous) => ({ ...previous, bottom: next.bottom.slice() }));
    setInitialHand(config.initialHand);
    runtime.current.mismatch = false;
    runtime.current.advisedKey = '';
    runtime.current.evidenceAt = Date.now();
    acceptGame(next);
    setError('');
  }
  /**
   * 换新一局：丢掉上一局的牌局记录和已锁定的底牌，回到「等待发牌」。之后识别到稳定的手牌和底牌就自动开局。
   * keepLandlord：保留点座位选好的地主（改地主需要重新开局时用）。
   */
  function newGame(keepLandlord = false): void {
    const rt = runtime.current;
    invalidate();
    rt.confirmedBottom = null;
    setBottomConfirmed(false);
    rt.mismatch = false;
    rt.unknown = false;
    rt.logical = '';
    rt.advisedKey = '';
    rt.evidenceAt = 0;
    rt.startBuffer = [];
    rt.inferredPass = null;
    rt.clockSeat = null;
    rt.clockStable = 0;
    rt.clockSeenAt = 0;
    current.current.game = null;
    setGame(null);
    if (!keepLandlord) {
      rt.landlordChoice = null;
      rt.landlordClicked = false;
      setLandlordChoice(null);
    }
    setInitialHand([]);
    setLatest({});
    setError('');
    setStatus('等待发牌');
  }
  /**
   * 点座位设地主。没有牌局：只记下选择，自动开局时用它；
   * 有牌局：能直接改就直接改（上家 ↔ 下家这类手牌张数不变的情况），改不了（比如要改成/改自我的地主，
   * 手牌张数不同，或出牌历史已和新座位顺序冲突）就按新地主重新开局（回到等待发牌）。
   */
  function chooseLandlord(seat: Seat): void {
    setLandlordChoice(seat);
    runtime.current.landlordChoice = seat;
    runtime.current.landlordClicked = true;
    if (!game || game.landlord === seat) return;
    try {
      acceptGame(gameState.correct(game, { landlord: seat }));
      setError('');
    } catch {
      newGame(true);
    }
  }
  function manual(seat: Seat, cards: number[], pass: boolean): void {
    try {
      if (!game) throw Error('请先确认初始牌局');
      acceptGame(pass ? gameState.recordPass(game, seat) : gameState.recordPlay(game, seat, cards));
      setError('');
    } catch (cause) {
      setError(messageOf(cause));
    }
  }
  /** silent：自动提示时不弹错（还没轮到我、识别暂时有问题都属于正常情况）。 */
  async function analyze(silent = false): Promise<void> {
    if (runtime.current.analysis) return;
    const rt = runtime.current;
    rt.analysis = true;
    let at = rt.revision;
    try {
      // 自动提示只在已有牌局时算；手动点分析可以没有牌局：先读画面，读到完整的手牌和底牌会自动开局。
      if (!game && silent) throw Error('请先确认初始牌局');
      if (rt.mismatch) throw Error('识别配置已变更，请重置牌局');
      if (!silent) {
        // 手动点分析：不等后台识别，当场连读几帧当前画面（画面没动也算稳定），
        // 对手出完的牌先记进牌局，再给出分析结果。
        for (let frame = 0; frame < SCAN_FRAMES; frame += 1) {
          for (let wait = 0; rt.inflight && wait < 40; wait += 1) await new Promise((resolve) => setTimeout(resolve, 50));
          // 这一帧没读成（缺模型、识别报错等）：错误已经由识别流程显示，不再叠加别的提示。
          if (!(await sample(false)) || !rt.active) return;
        }
        at = rt.revision;
        if (Date.now() - rt.evidenceAt > EVIDENCE_TTL_MS) throw Error('没能读到最新画面，请确认设备画面正常后重试');
      } else if (Date.now() - rt.evidenceAt > EVIDENCE_TTL_MS) {
        // 自动提示时识别结果超过 10 秒没更新：直接重新读一次当前画面再算。
        await sample(false);
        at = rt.revision;
        if (!rt.active) return;
        if (Date.now() - rt.evidenceAt > EVIDENCE_TTL_MS)
          throw Error('没能读到最新画面，请确认设备画面正常后重试');
      }
      if (rt.unknown) throw Error('识别返回了未知牌面标签');
      // 重新读画面可能已经把新的出牌记进了牌局，用最新的牌局。
      const state = current.current.game ?? game;
      if (!state) throw Error('还没识别到完整的手牌和底牌');
      const input = gameState.adviceInput(state);
      if (!input.ok) throw Error(adviceReasonText(input.reason, state.turn));
      setAdviceBusy(true);
      setError('');
      const response = (await sdk.invoke('model.infer', { input: input.input, timeout_ms: 10000 })) as {
        result: NonNullable<typeof advice>;
      };
      if (rt.active && at === rt.revision) {
        if (Date.now() - rt.evidenceAt > EVIDENCE_TTL_MS) throw Error('画面已过期，请重新采样');
        if (
          !response.result ||
          !Array.isArray(response.result.action) ||
          !Number.isFinite(response.result.value)
        )
          throw Error('模型返回格式错误');
        setAdvice({
          ...response.result,
          candidates: Array.isArray(response.result.candidates)
            ? response.result.candidates.filter(
                (item) =>
                  item &&
                  Array.isArray(item.action) &&
                  item.action.every((rank) => ranks.includes(rank)) &&
                  Number.isFinite(item.value),
              )
            : [],
        });
      }
    } catch (cause) {
      if (!silent && rt.active && at === rt.revision) setError(messageOf(cause));
    } finally {
      rt.analysis = false;
      if (rt.active) setAdviceBusy(false);
    }
  }
  // 自动提示：连续识别时，轮到我（牌局没有待处理项、未结束）就自动算建议，同一个决策点只算一次。
  useEffect(() => {
    const rt = runtime.current;
    if (!running || !game || game.over || game.turn !== 'self' || game.pending.length || rt.analysis) return;
    const key = `${game.history.length}:${game.hand.join(',')}`;
    if (rt.advisedKey === key) return;
    rt.advisedKey = key;
    void analyze(true);
    // analyze 每次渲染都是新函数，依赖牌局和运行状态即可。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, game]);  return {
    bottomConfirmed,
    device,
    settings,
    configure,
    setRecognizer,
    setSeatRegions,
    recognizeCurrent,
    frame,
    latest,
    game,
    initialHand,
    running,
    busy,
    error,
    status,
    advice,
    adviceBusy,
    sample,
    toggle,
    pause,
    deal,
    newGame,
    landlordChoice,
    chooseLandlord,
    manual,
    analyze,
  };
}
