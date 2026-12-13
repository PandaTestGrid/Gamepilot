/**
 * 设备画面 → 虚拟棋盘的同步编排：识别、自动跟随、轮到谁、手动校准网格。
 *
 * 识别由引擎里的棋盘模型完成（棋盘框和交叉点网格都由模型给出）；
 * 这里只管状态与副作用。识别出的局面通过 `pikafish.loadPosition` 搬到虚拟棋盘。
 */
import { useEffect, useRef, useState } from 'react';

import { messageOf } from '@/lib/errors';
import { parseCalibration, type Calibration } from './device-calibration';
import { parseFrame, type DeviceFrame } from './device-frame';
import { inferSideToMove, samePlacement, type Recognition } from './board-diff';
import { positionProblem } from './position-check';
import type { Device, ExtensionSdk } from './sdk';
import { formatFen, startPosition } from './position';
import type { Color, Piece, Position } from './types';
import type { PikafishController } from './use-pikafish';

export const AUTO_INTERVAL_MS = 1500;
/** 模型识别的结果（引擎里的 YOLOv8）：棋盘框由模型给出。 */
export interface ModelRecognition {
  frameId: string;
  width: number;
  height: number;
  imageBase64: string;
  board: string[];
  camp: 'red' | 'black';
  /** 交叉点网格（归一化，画面朝向）：点击与画面标注都用它，不需要用户标定。 */
  grid: { x0: number; y0: number; dx: number; dy: number } | null;
  /** false：画面里没有棋盘（这时没有网格，也没有棋子）。 */
  found?: boolean;
  pieces: number;
}

/** FEN 字母 → 棋子；未知字符当空格。 */
const PIECES_BY_CODE: Record<string, Piece> = {};
for (const color of ['red', 'black'] as const) {
  for (const kind of ['k', 'a', 'b', 'n', 'r', 'c', 'p'] as const) {
    PIECES_BY_CODE[color === 'red' ? kind.toUpperCase() : kind] = { color, kind };
  }
}

/** 引擎返回的 10×9 字符棋盘 → 内部棋盘数组。 */
export function boardFromModel(rows: readonly string[]): (Piece | null)[] {
  if (rows.length !== 10 || rows.some((row) => row.length !== 9)) throw Error('模型返回的棋盘格式不对');
  const board: (Piece | null)[] = [];
  for (const row of rows) for (const cell of row) board.push(PIECES_BY_CODE[cell] ?? null);
  return board;
}

function friendly(cause: unknown): string {
  const message = messageOf(cause);
  return /permission denied/i.test(message) ? '扩展缺少 vision.read 权限，请更新扩展' : message;
}

export function useDeviceSync(sdk: ExtensionSdk, pikafish: PikafishController, isVisible: () => boolean) {
  const [device, setDevice] = useState<Device | null>(sdk.context.device);
  const [frame, setFrame] = useState<DeviceFrame | null>(null);
  const [recognition, setRecognition] = useState<Recognition | null>(null);
  /** 模型识别时由引擎给出的交叉点网格。 */
  const [modelCalibration, setModelCalibration] = useState<Calibration | null>(null);
  /** 用户校准时拖出来的网格：优先于模型给的网格，点「恢复自动」才放弃（不存档，下次启动回到自动）。 */
  const [override, setOverride] = useState<Calibration | null>(null);
  const [auto, setAuto] = useState(false);
  const [busy, setBusy] = useState(false);
  /** 最近一次搬到虚拟棋盘的局面（FEN）：托管只在虚拟棋盘仍等于它时才出手。 */
  const [adoptedFen, setAdoptedFen] = useState<string | null>(null);
  /** 我方 = 画面下方那一方；轮到谁走由前后两次识别的差异推断，可手动切换。 */
  const [mySide, setMySide] = useState<Color | null>(null);
  const [turn, setTurn] = useState<Color | null>(null);
  // 手动拖的网格 > 模型自动网格；红在上始终跟模型认出的阵营一致。
  const activeGrid: Calibration | null = override
    ? { ...override, redOnTop: modelCalibration?.redOnTop ?? override.redOnTop }
    : modelCalibration;
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const latest = useRef({ device, frame, pikafish, mySide, grid: activeGrid });
  const runtime = useRef({
    inflight: false,
    adopted: null as (Piece | null)[] | null,
    candidate: null as { board: (Piece | null)[]; count: number } | null,
    /** 最近一次确定的行棋方：差异推断不出时沿用。 */
    side: null as Color | null,
    /** 画面是否正显示着截图：不显示时，自动识别拿到的新截图不用触发渲染。 */
    watch: false,
    /** 已经交给界面的状态：内容没变就不再 setState，界面才不会一闪一闪。 */
    shown: null as DeviceFrame | null,
    recognition: null as Recognition | null,
    grid: null as Calibration | null,
    alive: true,
  });
  const loadPosition = useRef(pikafish.loadPosition);

  useEffect(() => {
    latest.current = { device, frame, pikafish, mySide, grid: activeGrid };
    loadPosition.current = pikafish.loadPosition;
  });

  useEffect(() => {
    const rt = runtime.current;
    rt.alive = true;
    const stop = sdk.onContextChanged((context) => {
      setDevice(context.device);
      rt.adopted = null;
      rt.side = null;
      setMySide(null);
      setTurn(null);
    });
    return () => {
      rt.alive = false;
      stop();
    };
  }, [sdk]);

  async function capture(): Promise<DeviceFrame> {
    const current = latest.current.device;
    if (!current) throw Error('先选择并连接设备');
    const next = parseFrame(await sdk.invoke('vision.capture', { deviceId: current.id }));
    if (!runtime.current.alive) throw Error('面板已关闭');
    runtime.current.shown = next;
    setFrame(next);
    latest.current = { ...latest.current, frame: next };
    return next;
  }

  /** 自动识别带回的截图：只有正在显示截图、或尺寸变了（或还没有）才交给界面。 */
  function publishFrame(next: DeviceFrame): void {
    const rt = runtime.current;
    latest.current = { ...latest.current, frame: next };
    const shown = rt.shown;
    if (rt.watch || !shown || shown.width !== next.width || shown.height !== next.height) {
      rt.shown = next;
      setFrame(next);
    }
  }

  /** 识别结果没变就不重复发布（新数组也会触发整块棋盘重绘）。 */
  function publishRecognition(result: Recognition): void {
    const rt = runtime.current;
    const before = rt.recognition;
    if (
      before &&
      samePlacement(before.board, result.board) &&
      before.unsure.length === result.unsure.length &&
      before.unsure.every((index, at) => index === result.unsure[at])
    ) {
      return;
    }
    rt.recognition = result;
    setRecognition(result);
  }

  function publishGrid(next: Calibration): void {
    const before = runtime.current.grid;
    const close = (a: number, b: number): boolean => Math.abs(a - b) < 0.6;
    if (
      before &&
      before.redOnTop === next.redOnTop &&
      close(before.x0, next.x0) &&
      close(before.y0, next.y0) &&
      close(before.dx, next.dx) &&
      close(before.dy, next.dy)
    ) {
      return;
    }
    runtime.current.grid = next;
    setModelCalibration(next);
  }

  /** 界面告诉我们截图有没有在显示；刚显示出来时立刻抓一张新的。 */
  function watchFrame(on: boolean): void {
    if (runtime.current.watch === on) return;
    runtime.current.watch = on;
    if (on && latest.current.device) void refresh();
  }

  /**
   * 识别并把局面搬到虚拟棋盘；局面没变就什么都不做。
   * `requireStable`：自动跟随时同一局面要连续识别到两次才采纳，避开走子动画中途的画面。
   */
  function adopt(result: Recognition, current: Calibration, requireStable = false, forceAnalyse = false): void {
    const rt = runtime.current;
    publishRecognition(result);
    if (!result.board.some(Boolean)) {
      // 空棋盘（或摆棋界面）是正常情况：不报错，也不改动棋盘上的局面。
      setError('');
      setStatus('棋盘上没有棋子');
      return;
    }
    const position: Position = {
      board: result.board,
      side: 'red',
      halfmove: 0,
      fullmove: 1,
    };
    if (rt.adopted && samePlacement(rt.adopted, result.board)) {
      rt.candidate = null;
      // 局面没变：「分析一次」也要分析当前局面。
      if (forceAnalyse) latest.current.pikafish.analyse();
      return;
    }
    if (requireStable) {
      const seen = rt.candidate && samePlacement(rt.candidate.board, result.board) ? rt.candidate.count + 1 : 1;
      rt.candidate = { board: result.board, count: seen };
      if (seen < 2) return;
    }
    const bottom = current.redOnTop ? 'black' : 'red';
    // 第一次认出局面：开局红先；其它局面默认轮到我方（用户是在需要建议时点的识别），不对再点「轮到谁」切换。
    const fresh = samePlacement(result.board, startPosition().board) ? 'red' : bottom;
    const inferred = inferSideToMove(rt.adopted, result.board, rt.adopted ? (rt.side ?? bottom) : fresh);
    // 行棋方只能靠推断，错了会让「非行棋方被将军」；先试推断的，不行再试另一方。
    const sides = [inferred, inferred === 'red' ? 'black' : 'red'] as const;
    const legal = sides.find((side) => positionProblem({ ...position, side }) === null);
    if (!legal) {
      setError(`认出的局面不成立（${positionProblem({ ...position, side: inferred }) ?? ''}）：请确认棋盘完整可见、没有被遮挡`);
      return;
    }
    setError('');
    rt.candidate = null;
    position.side = legal;
    rt.adopted = result.board;
    rt.side = legal;
    setMySide(bottom);
    setTurn(legal);
    setAdoptedFen(formatFen(position));
    setStatus(`已识别 ${result.board.filter(Boolean).length} 子`);
    // 轮到我方才自动分析；对方走棋就等着（「分析一次」除外）。
    loadPosition.current(position, { analyse: forceAnalyse || legal === bottom });
  }

  /** 直接指定轮到谁（我方 / 敌方）；和当前一致就什么都不做。 */
  function chooseTurn(mine: boolean): void {
    const my = latest.current.mySide;
    if (!my) return;
    const want: Color = mine ? my : my === 'red' ? 'black' : 'red';
    if (latest.current.pikafish.position.side !== want) flipTurn();
  }

  /** 推断错了就手动切换轮到谁：重新搬运当前局面，轮到我方时立刻分析。 */
  function flipTurn(): void {
    const rt = runtime.current;
    const current = latest.current.pikafish.position;
    const side: Color = current.side === 'red' ? 'black' : 'red';
    const next: Position = { ...current, side };
    const problem = positionProblem(next);
    if (problem) {
      setError(`不能换：${problem}`);
      return;
    }
    setError('');
    rt.side = side;
    setTurn(side);
    setAdoptedFen(formatFen(next));
    loadPosition.current(next, { analyse: side === latest.current.mySide });
  }

  /** `silent`：自动识别的定时任务，不改 busy，否则按钮每隔几秒就变灰再恢复。 */
  async function run(task: () => Promise<void>, silent = false): Promise<void> {
    const rt = runtime.current;
    if (rt.inflight) return;
    rt.inflight = true;
    if (!silent) setBusy(true);
    try {
      await task();
    } catch (cause) {
      if (rt.alive) setError(friendly(cause));
    } finally {
      rt.inflight = false;
      if (rt.alive && !silent) setBusy(false);
    }
  }

  async function refresh(): Promise<void> {
    await run(async () => {
      setError('');
      await capture();
      setStatus('截图已刷新');
    });
  }

  /**
   * 用引擎里的棋盘模型识别：棋盘框和交叉点网格都由模型给出。
   * 返回 false 表示这台机器没有模型（旧引擎/旧扩展）。
   */
  async function modelRecognition(requireStable = false, forceAnalyse = false): Promise<boolean> {
    const current = latest.current.device;
    if (!current) throw Error('先选择并连接设备');
    let payload: unknown;
    try {
      payload = await sdk.invoke('vision.chess', { deviceId: current.id });
    } catch (cause) {
      const message = messageOf(cause);
      if (/chessboard\.onnx|onnxruntime|未提供此宿主方法|not allowed/.test(message)) return false;
      // 还没重启的旧引擎遇到没有棋盘的画面会直接抛错：同样当作「没有棋盘」，不刷红字。
      if (/没有找到棋盘/.test(message)) {
        setError('');
        setStatus('画面里没有找到棋盘');
        publishRecognition({ board: Array.from({ length: 90 }, () => null), scores: [], unsure: [] });
        return true;
      }
      throw cause;
    }
    const record = payload as ModelRecognition;
    if (!record || !Array.isArray(record.board)) throw Error('棋盘识别返回的数据不对');
    const next = parseFrame(record);
    if (!runtime.current.alive) throw Error('面板已关闭');
    publishFrame(next);
    // 画面里没有棋盘（别的界面、空棋盘、被遮挡）：不是错误，不刷红字，保留已有网格，也不动棋盘页的局面。
    if (record.found === false) {
      setError('');
      setStatus('画面里没有找到棋盘');
      publishRecognition({ board: Array.from({ length: 90 }, () => null), scores: [], unsure: [] });
      return true;
    }
    // 旧引擎的识别结果没有交叉点网格：不能据此点击，必须重启到新引擎。
    if (!record.grid) throw Error('引擎版本过旧，请重启 GamePilot');
    const { grid } = record;
    const lattice: Calibration = {
      x0: grid.x0 * next.width,
      y0: grid.y0 * next.height,
      dx: grid.dx * next.width,
      dy: grid.dy * next.height,
      // 画面下方是黑方时，红方在上。
      redOnTop: record.camp === 'black',
    };
    if (![lattice.x0, lattice.y0, lattice.dx, lattice.dy].every(Number.isFinite) || lattice.dx <= 0 || lattice.dy <= 0) {
      throw Error('棋盘识别返回的数据不对');
    }
    publishGrid(lattice);
    const board = boardFromModel(record.board);
    adopt({ board, scores: [], unsure: [] }, lattice, requireStable, forceAnalyse);
    return true;
  }

  /**
   * 识别一次。`requireStable`：自动跟随时的定时任务（静默，同一局面连续两次才采纳）。
   * `analyse`：「分析一次」——不管轮到谁，识别完都分析当前局面。
   */
  async function sync(requireStable = false, analyse = false): Promise<void> {
    await run(async () => {
      if (!(await modelRecognition(requireStable, analyse))) {
        throw Error('没有棋盘识别模型，请更新扩展并重启 GamePilot');
      }
    }, requireStable);
  }

  /** 校准：拖动过程中只改显示。 */
  function previewGrid(next: Calibration): void {
    setOverride(next);
  }

  /** 校准：松手后网格生效（本次运行有效，不存档）。 */
  function commitGrid(next: Calibration): void {
    const parsed = parseCalibration(next);
    if (!parsed) return;
    setOverride(parsed);
    setError('');
  }

  /** 放弃手动网格，回到模型自动给出的网格。 */
  function clearGrid(): void {
    setOverride(null);
  }

  const syncRef = useRef(sync);
  useEffect(() => {
    syncRef.current = sync;
  });

  useEffect(() => {
    if (!auto) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async (): Promise<void> => {
      if (stopped) return;
      // 面板被切到后台标签时不要白白截图。
      if (isVisible() && !document.hidden) await syncRef.current(true);
      if (!stopped) timer = setTimeout(() => void tick(), AUTO_INTERVAL_MS);
    };
    void tick();
    return () => {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [auto, isVisible]);

  return {
    device,
    frame,
    recognition,
    auto,
    busy,
    status,
    error,
    adoptedFen,
    mySide,
    turn,
    flipTurn,
    chooseTurn,
    modelCalibration,
    activeCalibration: activeGrid,
    hasGridOverride: override !== null,
    previewGrid,
    commitGrid,
    clearGrid,
    refresh,
    watchFrame,
    sync,
    setAuto,
  };
}

export type DeviceSync = ReturnType<typeof useDeviceSync>;
