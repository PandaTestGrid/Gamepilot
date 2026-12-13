/**
 * 设备画面 → 棋盘的同步编排：识别、自动跟随、我方执黑还是执白、手动校准网格。
 *
 * 识别由引擎完成（`vision.gomoku`：找棋盘、交叉点网格、黑白子）；这里只管状态与副作用。
 * 黑先，所以轮到谁由棋子数直接算出来；我方执黑还是执白是用户的选择（存档）。
 */
import { useEffect, useRef, useState } from 'react';

import { messageOf } from '@/lib/errors';
import { addedStone, boardFromRows, emptyBoard, rowsFromBoard, samePlacement, sideToMove, stoneCounts, winner, type Board, type Cell, type Side } from './board';
import { parseFrame, type DeviceFrame } from './device-frame';
import { parseCalibration, type Calibration } from './grid';
import type { Device, ExtensionSdk, Point } from './sdk';
import type { GomokuController } from './use-gomoku';

export const AUTO_INTERVAL_MS = 1500;

/** 引擎 `vision.gomoku` 的返回。 */
export interface GomokuRecognition {
  frameId: string;
  width: number;
  height: number;
  imageBase64: string;
  /** false：画面里没有棋盘（这时没有网格，也没有棋子）。 */
  found?: boolean;
  board: string[];
  /** 交叉点网格（归一化，画面朝向）。 */
  grid: { x0: number; y0: number; dx: number; dy: number } | null;
  stones: number;
}

function friendly(cause: unknown): string {
  const message = messageOf(cause);
  return /permission denied/i.test(message) ? '扩展缺少 vision.read 权限，请更新扩展' : message;
}

function parseSide(value: unknown): Side | null {
  return value === 'black' || value === 'white' ? value : null;
}

export function useDeviceSync(sdk: ExtensionSdk, gomoku: GomokuController, isVisible: () => boolean) {
  const [device, setDevice] = useState<Device | null>(sdk.context.device);
  const [frame, setFrame] = useState<DeviceFrame | null>(null);
  const [recognition, setRecognition] = useState<Board | null>(null);
  /** 模型识别时由引擎给出的交叉点网格。 */
  const [modelCalibration, setModelCalibration] = useState<Calibration | null>(null);
  /** 用户校准时拖出来的网格：优先于引擎给的网格，点「恢复自动」才放弃（不存档）。 */
  const [override, setOverride] = useState<Calibration | null>(null);
  const [auto, setAuto] = useState(false);
  const [busy, setBusy] = useState(false);
  /** 最近一次搬进棋盘的局面（`轮到谁:棋盘`）：自动落子只在棋盘仍等于它时才出手。 */
  const [adoptedKey, setAdoptedKey] = useState<string | null>(null);
  const [turn, setTurn] = useState<Side | null>(null);
  /** 最近一手：相邻两次识别之间多出来的那颗子，画面上用小标记标出来。 */
  const [lastStone, setLastStone] = useState<Point | null>(null);
  // 用户改过之后以本地的为准；没改过用存档（存档只在启动时读一次），默认执黑。
  const [editedSide, setEditedSide] = useState<Side | undefined>(undefined);
  const mySide: Side = editedSide ?? parseSide(gomoku.saved.mySide) ?? 'black';
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  // 手动校准的网格 > 引擎自动给的网格。
  const activeGrid: Calibration | null = override ?? modelCalibration;
  const latest = useRef({ device, gomoku, mySide, grid: activeGrid });
  const runtime = useRef({
    inflight: false,
    adopted: null as Board | null,
    candidate: null as { board: Board; count: number } | null,
    /** 画面是否正显示着设备画面（校准中）：不显示时，自动识别拿到的新画面不用触发渲染。 */
    watch: false,
    /** 已经交给界面的状态：内容没变就不再 setState，界面才不会一闪一闪。 */
    shown: null as DeviceFrame | null,
    recognition: null as Board | null,
    grid: null as Calibration | null,
    alive: true,
  });

  useEffect(() => {
    latest.current = { device, gomoku, mySide, grid: activeGrid };
  });

  useEffect(() => {
    const rt = runtime.current;
    rt.alive = true;
    const stop = sdk.onContextChanged((context) => {
      setDevice(context.device);
      rt.adopted = null;
      rt.candidate = null;
      setTurn(null);
      setAdoptedKey(null);
      setLastStone(null);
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
    return next;
  }

  /** 自动识别带回的画面：只有正在校准、或尺寸变了（或还没有）才交给界面。 */
  function publishFrame(next: DeviceFrame): void {
    const rt = runtime.current;
    const shown = rt.shown;
    if (rt.watch || !shown || shown.width !== next.width || shown.height !== next.height) {
      rt.shown = next;
      setFrame(next);
    }
  }

  /** 识别结果没变就不重复发布（新数组也会触发整块棋盘重绘）。 */
  function publishRecognition(board: Board): void {
    const rt = runtime.current;
    if (rt.recognition && samePlacement(rt.recognition, board)) return;
    rt.recognition = board;
    setRecognition(board);
  }

  function publishGrid(next: Calibration): void {
    const before = runtime.current.grid;
    const close = (a: number, b: number): boolean => Math.abs(a - b) < 0.6;
    if (before && close(before.x0, next.x0) && close(before.y0, next.y0) && close(before.dx, next.dx) && close(before.dy, next.dy)) {
      return;
    }
    runtime.current.grid = next;
    setModelCalibration(next);
  }

  /** 界面告诉我们是否在校准（需要设备画面）；刚进入时立刻抓一张新的。 */
  function watchFrame(on: boolean): void {
    if (runtime.current.watch === on) return;
    runtime.current.watch = on;
    if (on && latest.current.device) void refresh();
  }

  /**
   * 把识别出的棋盘搬进来；局面没变就什么都不做。
   * `requireStable`：自动跟随时同一局面要连续识别到两次才采纳，避开落子动画中途的画面。
   * `forceAnalyse`：「分析一次」——不管轮到谁都分析。
   */
  function adopt(board: Board, requireStable: boolean, forceAnalyse: boolean): void {
    const rt = runtime.current;
    const { gomoku: controller, mySide: mine } = latest.current;
    publishRecognition(board);
    const side = sideToMove(board);
    if (!side) {
      // 多半是落子动画中途、或有棋子没认出来：不是需要用户处理的错误，状态条提示一下，下一次识别自然会恢复。
      const { black, white } = stoneCounts(board);
      setError('');
      setStatus(`棋子数对不上（黑 ${black}、白 ${white}）`);
      return;
    }
    if (rt.adopted && samePlacement(rt.adopted, board)) {
      rt.candidate = null;
      // 局面没变：「分析一次」也要分析当前局面。
      if (forceAnalyse) controller.analyse();
      return;
    }
    if (requireStable) {
      const seen = rt.candidate && samePlacement(rt.candidate.board, board) ? rt.candidate.count + 1 : 1;
      rt.candidate = { board, count: seen };
      if (seen < 2) return;
    }
    setError('');
    rt.candidate = null;
    setLastStone(addedStone(rt.adopted, board));
    rt.adopted = board;
    setTurn(side);
    setAdoptedKey(`${side}:${rowsFromBoard(board).join('')}`);
    const { black, white } = stoneCounts(board);
    const won = winner(board);
    if (won) {
      setStatus(won === 'black' ? '黑方五连，已分出胜负' : '白方五连，已分出胜负');
      controller.loadPosition({ board: board as Cell[], side }, { analyse: false });
      return;
    }
    setStatus(black + white === 0 ? '空棋盘' : `已识别 ${black + white} 子`);
    // 轮到我方才自动分析；对方走棋就等着（「分析一次」除外）。
    controller.loadPosition({ board: board as Cell[], side }, { analyse: forceAnalyse || side === mine });
  }

  /** 我方执黑还是执白：存档；已经有局面且轮到新选的这方，立刻分析。 */
  function setMySide(side: Side): void {
    if (side === latest.current.mySide) return;
    setEditedSide(side);
    latest.current = { ...latest.current, mySide: side };
    latest.current.gomoku.saveExtra('mySide', side);
    const rt = runtime.current;
    if (rt.adopted && turn === side && !winner(rt.adopted)) latest.current.gomoku.analyse();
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
      setStatus('画面已刷新');
    });
  }

  async function recognise(requireStable: boolean, forceAnalyse: boolean): Promise<void> {
    const current = latest.current.device;
    if (!current) throw Error('先选择并连接设备');
    let payload: unknown;
    try {
      payload = await sdk.invoke('vision.gomoku', { deviceId: current.id });
    } catch (cause) {
      const message = messageOf(cause);
      if (/未提供此宿主方法|not allowed|unknown method/i.test(message)) {
        throw Error('引擎版本过旧，请重启 GamePilot', { cause });
      }
      // 旧引擎遇到没有棋盘的画面会直接抛错：同样当作「没有棋盘」，不刷红字。
      if (/没有找到棋盘/.test(message)) {
        setError('');
        setStatus('画面里没有找到棋盘');
        publishRecognition(emptyBoard());
        return;
      }
      throw cause;
    }
    const record = payload as GomokuRecognition;
    if (!record || !Array.isArray(record.board)) throw Error('棋盘识别返回的数据不对');
    const next = parseFrame(record);
    if (!runtime.current.alive) throw Error('面板已关闭');
    publishFrame(next);
    // 画面里没有棋盘（别的界面、被遮挡）：不是错误，不刷红字，保留已有网格，也不动棋盘上的局面。
    if (record.found === false || !record.grid) {
      setError('');
      setStatus('画面里没有找到棋盘');
      publishRecognition(emptyBoard());
      return;
    }
    const grid: Calibration = {
      x0: record.grid.x0 * next.width,
      y0: record.grid.y0 * next.height,
      dx: record.grid.dx * next.width,
      dy: record.grid.dy * next.height,
    };
    if (!parseCalibration(grid)) throw Error('棋盘识别返回的数据不对');
    publishGrid(grid);
    adopt(boardFromRows(record.board), requireStable, forceAnalyse);
  }

  /**
   * 识别一次。`requireStable`：自动跟随时的定时任务（静默，同一局面连续两次才采纳）。
   * `analyse`：「分析一次」——不管轮到谁，识别完都分析当前局面。
   */
  async function sync(requireStable = false, analyse = false): Promise<void> {
    await run(() => recognise(requireStable, analyse), requireStable);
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

  /** 放弃手动网格，回到引擎自动给出的网格。 */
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
    adoptedKey,
    mySide,
    setMySide,
    turn,
    lastStone,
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
