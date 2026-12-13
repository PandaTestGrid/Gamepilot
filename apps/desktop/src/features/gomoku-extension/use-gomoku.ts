/**
 * 五子棋分析控制器：当前局面（棋盘 + 轮到谁）、AI 水平、引擎分析状态。
 * 局面由设备识别搬进来（见 use-device-sync.ts），这里不负责落子。
 */
import { useEffect, useRef, useState } from 'react';

import { messageOf } from '@/lib/errors';
import { AI_LEVELS, DEFAULT_LEVEL, parseLevel } from './ai-level';
import { SIZE, emptyBoard, positionProblem, rowsFromBoard, type Cell, type Side } from './board';
import type { AnalysisLine, AnalysisResult, AnalysisScore, ExtensionSdk, Point } from './sdk';

/** 宿主调用的超时（引擎自己的思考时间上限在 input.timeout_ms 里）。 */
export const INFER_TIMEOUT_MS = 30_000;
export const MULTIPV = 3;

export interface GomokuPosition {
  board: Cell[];
  side: Side;
}

export interface AnalysisState {
  status: 'idle' | 'running' | 'done' | 'error';
  result: AnalysisResult | null;
  error: string;
}

const IDLE: AnalysisState = { status: 'idle', result: null, error: '' };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function numberField(record: Record<string, unknown>, key: string): number {
  const value = record[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function pointFrom(value: unknown): Point | null {
  if (!isRecord(value)) return null;
  const { x, y } = value;
  if (!Number.isInteger(x) || !Number.isInteger(y)) return null;
  const px = x as number;
  const py = y as number;
  return px >= 0 && px < SIZE && py >= 0 && py < SIZE ? { x: px, y: py } : null;
}

function scoreFrom(value: unknown): AnalysisScore | null {
  if (!isRecord(value)) return null;
  const type = value.type;
  const amount = value.value;
  if ((type !== 'cp' && type !== 'mate') || typeof amount !== 'number' || !Number.isFinite(amount)) return null;
  return { type, value: amount };
}

function lineFrom(value: unknown, index: number): AnalysisLine | null {
  if (!isRecord(value)) return null;
  const score = scoreFrom(value.score);
  if (!score || !Array.isArray(value.pv)) return null;
  const pv = value.pv.map(pointFrom).filter((point): point is Point => point !== null);
  return {
    multipv: typeof value.multipv === 'number' ? value.multipv : index + 1,
    depth: numberField(value, 'depth'),
    score,
    pv,
  };
}

/** 引擎返回值 → 分析结果；格式不对返回 null。 */
export function analysisFrom(value: unknown): AnalysisResult | null {
  if (!isRecord(value)) return null;
  const board = value.board;
  const side = value.side;
  const bestMove = pointFrom(value.bestMove);
  const score = scoreFrom(value.score);
  if (!Array.isArray(board) || board.length !== SIZE || !board.every((row) => typeof row === 'string')) return null;
  if ((side !== 'black' && side !== 'white') || !bestMove || !score || !Array.isArray(value.lines)) return null;
  const engine = value.engine;
  return {
    board,
    side,
    bestMove,
    depth: numberField(value, 'depth'),
    seldepth: numberField(value, 'seldepth'),
    nodes: numberField(value, 'nodes'),
    nps: numberField(value, 'nps'),
    timeMs: numberField(value, 'timeMs'),
    score,
    lines: value.lines.map(lineFrom).filter((line): line is AnalysisLine => line !== null),
    engine: { name: isRecord(engine) && typeof engine.name === 'string' ? engine.name : '' },
  };
}

export function useGomoku(sdk: ExtensionSdk) {
  const [position, setPosition] = useState<GomokuPosition>(() => ({ board: emptyBoard(), side: 'black' }));
  const [level, setLevelState] = useState(DEFAULT_LEVEL);
  const [analysis, setAnalysis] = useState<AnalysisState>(IDLE);
  /** 上一次完成的分析：新局面还在分析时，面板继续显示它（变淡），而不是闪成空白。 */
  const [lastResult, setLastResult] = useState<AnalysisResult | null>(null);
  const runtime = useRef({ epoch: 0, inflight: false, alive: true });
  /** 存储里除 AI 水平以外的内容（背景、我方执黑白）：每次写存储都要带上，免得互相覆盖。 */
  const extras = useRef<Record<string, unknown>>({});
  const [saved, setSaved] = useState<Record<string, unknown>>({});
  const current = useRef({ position, level });

  useEffect(() => {
    current.current = { position, level };
  }, [position, level]);

  useEffect(() => {
    const instance = runtime.current;
    instance.alive = true;
    void sdk
      .invoke('storage.get')
      .then((value) => {
        if (!instance.alive) return;
        const stored = (value as { value?: unknown } | null)?.value;
        if (!isRecord(stored)) return;
        setLevelState(parseLevel(stored.level));
        const rest = Object.fromEntries(Object.entries(stored).filter(([key]) => key !== 'level'));
        extras.current = rest;
        setSaved(rest);
      })
      .catch(() => undefined);
    return () => {
      instance.alive = false;
      instance.epoch++;
      instance.inflight = false;
    };
  }, [sdk]);

  function persist(nextLevel: number): void {
    void sdk.invoke('storage.set', { value: { ...extras.current, level: nextLevel } }).catch(() => undefined);
  }

  function saveExtra(key: string, value: unknown): void {
    extras.current = { ...extras.current, [key]: value };
    persist(current.current.level);
  }

  function setLevel(next: number): void {
    const clamped = parseLevel(next);
    setLevelState(clamped);
    persist(clamped);
  }

  function invalidate(): void {
    runtime.current.epoch++;
    runtime.current.inflight = false;
    setAnalysis(IDLE);
  }

  async function runAnalysis(target: GomokuPosition, explicit: boolean): Promise<void> {
    const problem = positionProblem(target.board);
    if (problem) {
      // 局面不能分析（比如已经分出胜负）：自动触发时只静默跳过，手动点才报原因。
      if (explicit) setAnalysis({ status: 'error', result: null, error: problem });
      return;
    }
    const rt = runtime.current;
    if (rt.inflight) return;
    const epoch = ++rt.epoch;
    rt.inflight = true;
    setAnalysis({ status: 'running', result: null, error: '' });
    const settings = AI_LEVELS[current.current.level] ?? AI_LEVELS[DEFAULT_LEVEL];
    try {
      const response = await sdk.invoke('model.infer', {
        input: {
          board: rowsFromBoard(target.board),
          side: target.side,
          depth: settings.depth,
          multipv: MULTIPV,
          timeout_ms: settings.timeMs,
          rule: 'freestyle',
        },
        timeout_ms: INFER_TIMEOUT_MS,
      });
      if (!rt.alive || epoch !== rt.epoch) return;
      const result = analysisFrom(response);
      if (!result) throw Error('模型返回格式错误');
      setLastResult(result);
      setAnalysis({ status: 'done', result, error: '' });
    } catch (cause) {
      if (!rt.alive || epoch !== rt.epoch) return;
      setAnalysis({ status: 'error', result: null, error: messageOf(cause) });
    } finally {
      if (rt.alive && epoch === rt.epoch) rt.inflight = false;
    }
  }

  function analyse(): void {
    if (runtime.current.inflight) return;
    void runAnalysis(current.current.position, true);
  }

  function stop(): void {
    invalidate();
  }

  /** 把设备识别出的局面搬进来；`analyse` 为 false（轮到对方）时只换局面，不分析。 */
  function loadPosition(next: GomokuPosition, options: { analyse?: boolean } = {}): void {
    invalidate();
    setPosition(next);
    current.current = { ...current.current, position: next };
    if (options.analyse !== false) void runAnalysis(next, false);
  }

  const rows = rowsFromBoard(position.board);
  const key = `${position.side}:${rows.join('')}`;
  let bestMove: Point | null = null;
  const result = analysis.result;
  if (result && result.side === position.side && result.board.join('') === rows.join('')) bestMove = result.bestMove;

  return {
    position,
    key,
    level,
    analysis,
    lastResult,
    bestMove,
    canAnalyse: positionProblem(position.board) === null && analysis.status !== 'running',
    busy: analysis.status === 'running',
    setLevel,
    analyse,
    stop,
    loadPosition,
    saveExtra,
    saved,
  };
}

export type GomokuController = ReturnType<typeof useGomoku>;
