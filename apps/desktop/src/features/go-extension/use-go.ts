/**
 * 围棋分析控制器：当前局面（棋盘 + 轮到谁）、AI 水平 / 贴目 / 规则、引擎分析状态。
 * 局面由设备识别搬进来（见 use-device-sync.ts），这里不负责落子。
 */
import { useEffect, useRef, useState } from 'react';

import { messageOf } from '@/lib/errors';
import { AI_LEVELS, DEFAULT_KOMI, DEFAULT_LEVEL, DEFAULT_RULES, parseKomi, parseLevel, parseRules, type Rules } from './ai-level';
import { emptyBoard, isSize, positionKey, positionProblem, rowsFromBoard, sizeOf, type Cell, type Side } from './board';
import type { AnalysisLine, AnalysisResult, ExtensionSdk, Move } from './sdk';

/** 宿主调用的超时（引擎自己的思考时间上限在 input.timeout_ms 里）。 */
export const INFER_TIMEOUT_MS = 60_000;
export const MULTIPV = 3;

export interface GoPosition {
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

function moveFrom(value: unknown, size: number): Move | null {
  if (value === 'pass') return 'pass';
  if (!isRecord(value)) return null;
  const { x, y } = value;
  if (!Number.isInteger(x) || !Number.isInteger(y)) return null;
  const px = x as number;
  const py = y as number;
  return px >= 0 && px < size && py >= 0 && py < size ? { x: px, y: py } : null;
}

function lineFrom(value: unknown, index: number, size: number): AnalysisLine | null {
  if (!isRecord(value)) return null;
  const move = moveFrom(value.move, size);
  if (!move || !Array.isArray(value.pv)) return null;
  const pv = value.pv.map((item) => moveFrom(item, size)).filter((item): item is Move => item !== null);
  return {
    multipv: typeof value.multipv === 'number' ? value.multipv : index + 1,
    move,
    visits: numberField(value, 'visits'),
    winrate: numberField(value, 'winrate'),
    scoreLead: numberField(value, 'scoreLead'),
    pv,
  };
}

/** 引擎返回值 → 分析结果；格式不对返回 null。 */
export function analysisFrom(value: unknown): AnalysisResult | null {
  if (!isRecord(value)) return null;
  const size = value.size;
  const board = value.board;
  const side = value.side;
  if (typeof size !== 'number' || !isSize(size)) return null;
  if (!Array.isArray(board) || board.length !== size || !board.every((row) => typeof row === 'string')) return null;
  const bestMove = moveFrom(value.bestMove, size);
  if ((side !== 'black' && side !== 'white') || !bestMove || !Array.isArray(value.lines)) return null;
  if (typeof value.winrate !== 'number' || typeof value.scoreLead !== 'number') return null;
  const engine = value.engine;
  return {
    size,
    board,
    side,
    bestMove,
    winrate: value.winrate,
    scoreLead: value.scoreLead,
    visits: numberField(value, 'visits'),
    timeMs: numberField(value, 'timeMs'),
    nps: numberField(value, 'nps'),
    lines: value.lines.map((line, index) => lineFrom(line, index, size)).filter((line): line is AnalysisLine => line !== null),
    engine: {
      name: isRecord(engine) && typeof engine.name === 'string' ? engine.name : '',
      network: isRecord(engine) && typeof engine.network === 'string' ? engine.network : '',
    },
  };
}

/** 存储里的几个设置字段（AI 水平 / 贴目 / 规则）；其余字段（背景、我方执黑白）原样保留。 */
const SETTING_KEYS = ['level', 'komi', 'rules'];

export function useGo(sdk: ExtensionSdk) {
  const [position, setPosition] = useState<GoPosition>(() => ({ board: emptyBoard(), side: 'black' }));
  const [level, setLevelState] = useState(DEFAULT_LEVEL);
  const [komi, setKomiState] = useState(DEFAULT_KOMI);
  const [rules, setRulesState] = useState<Rules>(DEFAULT_RULES);
  const [analysis, setAnalysis] = useState<AnalysisState>(IDLE);
  /** 上一次完成的分析：新局面还在分析时，面板继续显示它（变淡），而不是闪成空白。 */
  const [lastResult, setLastResult] = useState<AnalysisResult | null>(null);
  const runtime = useRef({ epoch: 0, inflight: false, alive: true });
  /** 存储里设置以外的内容：每次写存储都要带上，免得互相覆盖。 */
  const extras = useRef<Record<string, unknown>>({});
  const [saved, setSaved] = useState<Record<string, unknown>>({});
  const current = useRef({ position, level, komi, rules });

  useEffect(() => {
    current.current = { position, level, komi, rules };
  }, [position, level, komi, rules]);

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
        setKomiState(parseKomi(stored.komi));
        setRulesState(parseRules(stored.rules));
        const rest = Object.fromEntries(Object.entries(stored).filter(([key]) => !SETTING_KEYS.includes(key)));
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

  function persist(settings: { level: number; komi: number; rules: Rules }): void {
    void sdk.invoke('storage.set', { value: { ...extras.current, ...settings } }).catch(() => undefined);
  }

  function saveExtra(key: string, value: unknown): void {
    extras.current = { ...extras.current, [key]: value };
    const { level: l, komi: k, rules: r } = current.current;
    persist({ level: l, komi: k, rules: r });
  }

  function setLevel(next: number): void {
    const clamped = parseLevel(next);
    setLevelState(clamped);
    current.current = { ...current.current, level: clamped };
    persist({ level: clamped, komi: current.current.komi, rules: current.current.rules });
  }

  function setKomi(next: number): void {
    const clamped = parseKomi(next);
    setKomiState(clamped);
    current.current = { ...current.current, komi: clamped };
    persist({ level: current.current.level, komi: clamped, rules: current.current.rules });
  }

  function setRules(next: Rules): void {
    const clamped = parseRules(next);
    setRulesState(clamped);
    current.current = { ...current.current, rules: clamped };
    persist({ level: current.current.level, komi: current.current.komi, rules: clamped });
  }

  function invalidate(): void {
    runtime.current.epoch++;
    runtime.current.inflight = false;
    setAnalysis(IDLE);
  }

  async function runAnalysis(target: GoPosition, explicit: boolean): Promise<void> {
    const problem = positionProblem(target.board);
    if (problem) {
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
          komi: current.current.komi,
          rules: current.current.rules,
          visits: settings.visits,
          multipv: MULTIPV,
          timeout_ms: settings.timeMs,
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
  function loadPosition(next: GoPosition, options: { analyse?: boolean } = {}): void {
    invalidate();
    setPosition(next);
    current.current = { ...current.current, position: next };
    if (options.analyse !== false) void runAnalysis(next, false);
  }

  const key = positionKey(position.board, position.side);
  let bestMove: Move | null = null;
  const result = analysis.result;
  if (result && result.side === position.side && result.board.join('|') === rowsFromBoard(position.board).join('|')) {
    bestMove = result.bestMove;
  }

  return {
    position,
    size: sizeOf(position.board),
    key,
    level,
    komi,
    rules,
    analysis,
    lastResult,
    bestMove,
    canAnalyse: positionProblem(position.board) === null && analysis.status !== 'running',
    busy: analysis.status === 'running',
    setLevel,
    setKomi,
    setRules,
    analyse,
    stop,
    loadPosition,
    saveExtra,
    saved,
  };
}

export type GoController = ReturnType<typeof useGo>;

