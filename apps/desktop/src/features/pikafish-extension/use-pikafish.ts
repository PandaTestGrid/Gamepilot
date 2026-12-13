/**
 * Pikafish 面板的状态与 RPC 编排：局面编辑、走子、分析（MultiPV）、设置记忆。
 *
 * React 组件只负责编排这里暴露的动作；宿主 SDK 只有 storage / model.infer 两个白名单方法。
 */
import { useEffect, useRef, useState } from 'react';

import { messageOf } from '@/lib/errors';
import { kingsPresent } from './moves';
import { positionProblem } from './position-check';
import { formatFen, parseFen, parseUci, startPosition } from './position';
import type { Move, Position } from './types';
import type { AnalysisLine, AnalysisResult, AnalysisScore, ExtensionSdk } from './sdk';

export const DEPTH_MIN = 6;
export const DEPTH_MAX = 30;
export const MULTIPV_MIN = 1;
export const MULTIPV_MAX = 5;
export const DEFAULT_DEPTH = 16;
export const DEFAULT_MULTIPV = 3;
const INFER_TIMEOUT_MS = 20_000;

export interface PikafishSettings {
  depth: number;
  multipv: number;
}

export type AnalysisStatus = 'idle' | 'running' | 'done' | 'error';

export interface AnalysisState {
  status: AnalysisStatus;
  result: AnalysisResult | null;
  error: string;
}

const IDLE: AnalysisState = { status: 'idle', result: null, error: '' };

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : fallback;
}

function isScore(value: unknown): value is AnalysisScore {
  if (!value || typeof value !== 'object') return false;
  const record = value as { type?: unknown; value?: unknown };
  return (record.type === 'cp' || record.type === 'mate') && typeof record.value === 'number' && Number.isFinite(record.value);
}

function numberField(record: Record<string, unknown>, key: string): number {
  const value = record[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function parseLine(value: unknown, index: number): AnalysisLine | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const score = record.score;
  const pv = record.pv;
  if (!isScore(score) || !Array.isArray(pv)) return null;
  return {
    multipv: typeof record.multipv === 'number' ? record.multipv : index + 1,
    depth: numberField(record, 'depth'),
    seldepth: numberField(record, 'seldepth'),
    score,
    pv: pv.filter((step): step is string => typeof step === 'string'),
  };
}

/** 兼容宿主直接返回结果、以及 worker 包一层 `{result}` 两种形状。 */
function analysisFrom(value: unknown): AnalysisResult | null {
  let candidate = value;
  if (candidate && typeof candidate === 'object' && 'result' in candidate) {
    const nested = (candidate as { result?: unknown }).result;
    if (nested && typeof nested === 'object') candidate = nested;
  }
  if (!candidate || typeof candidate !== 'object') return null;
  const record = candidate as Record<string, unknown>;
  const fen = record.fen;
  const bestMove = record.bestMove;
  const lines = record.lines;
  const score = record.score;
  const ponder = record.ponder;
  if (typeof fen !== 'string' || typeof bestMove !== 'string' || !Array.isArray(lines) || !isScore(score)) {
    return null;
  }
  const engine = record.engine && typeof record.engine === 'object' ? (record.engine as { name?: unknown }) : null;
  return {
    fen,
    bestMove,
    ...(typeof ponder === 'string' ? { ponder } : {}),
    depth: numberField(record, 'depth'),
    seldepth: numberField(record, 'seldepth'),
    nodes: numberField(record, 'nodes'),
    nps: numberField(record, 'nps'),
    timeMs: numberField(record, 'timeMs'),
    score,
    lines: lines.map((line, index) => parseLine(line, index)).filter((line): line is AnalysisLine => line !== null),
    engine: { name: engine && typeof engine.name === 'string' ? engine.name : '' },
  };
}

export function usePikafish(sdk: ExtensionSdk) {
  const [position, setPosition] = useState<Position>(() => startPosition());
  const [settings, setSettings] = useState<PikafishSettings>({ depth: DEFAULT_DEPTH, multipv: DEFAULT_MULTIPV });
  const [analysis, setAnalysis] = useState<AnalysisState>(IDLE);
  /** 上一次完成的分析：新局面还在分析时，面板继续显示它（变淡），而不是闪成空白。 */
  const [lastResult, setLastResult] = useState<AnalysisResult | null>(null);
  const runtime = useRef({ epoch: 0, inflight: false, alive: true });
  /** 存储里除分析设置以外的内容（背景等）：每次写存储都要带上，免得互相覆盖。 */
  const extras = useRef<Record<string, unknown>>({});
  const [saved, setSaved] = useState<Record<string, unknown>>({});
  const current = useRef({ position, settings });

  useEffect(() => {
    current.current = { position, settings };
  }, [position, settings]);

  useEffect(() => {
    const instance = runtime.current;
    instance.alive = true;
    void sdk
      .invoke('storage.get')
      .then((value) => {
        if (!instance.alive) return;
        const saved = (value as { value?: unknown } | null)?.value;
        if (!saved || typeof saved !== 'object') return;
        const record = saved as Record<string, unknown>;
        setSettings({
          depth: clampInt(record.depth, DEPTH_MIN, DEPTH_MAX, DEFAULT_DEPTH),
          multipv: clampInt(record.multipv, MULTIPV_MIN, MULTIPV_MAX, DEFAULT_MULTIPV),
        });
        const rest = Object.fromEntries(
          Object.entries(record).filter(([key]) => key !== 'depth' && key !== 'multipv' && key !== 'flipped'),
        );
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

  function persist(nextSettings: PikafishSettings): void {
    void sdk
      .invoke('storage.set', {
        value: { ...extras.current, depth: nextSettings.depth, multipv: nextSettings.multipv },
      })
      .catch(() => undefined);
  }

  function saveExtra(key: string, value: unknown): void {
    extras.current = { ...extras.current, [key]: value };
    persist(current.current.settings);
  }

  function invalidate(): void {
    runtime.current.epoch++;
    runtime.current.inflight = false;
    setAnalysis(IDLE);
  }

  async function runAnalysis(target: Position, explicit: boolean): Promise<void> {
    const problem = positionProblem(target);
    if (problem) {
      // 局面不合法时引擎会直接崩溃：不发请求，给出具体原因。
      if (explicit || problem !== '缺少将帅') setAnalysis({ status: 'error', result: null, error: problem });
      return;
    }
    const rt = runtime.current;
    if (rt.inflight) return;
    const epoch = ++rt.epoch;
    rt.inflight = true;
    setAnalysis({ status: 'running', result: null, error: '' });
    const { depth, multipv } = current.current.settings;
    try {
      const response = await sdk.invoke('model.infer', {
        input: { fen: formatFen(target), depth, multipv },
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
    const rt = runtime.current;
    rt.epoch++;
    rt.inflight = false;
    setAnalysis(IDLE);
  }

  function setDepth(value: number): void {
    const next = { ...current.current.settings, depth: clampInt(value, DEPTH_MIN, DEPTH_MAX, DEFAULT_DEPTH) };
    setSettings(next);
    persist(next);
  }

  function setMultipv(value: number): void {
    const next = { ...current.current.settings, multipv: clampInt(value, MULTIPV_MIN, MULTIPV_MAX, DEFAULT_MULTIPV) };
    setSettings(next);
    persist(next);
  }

  function applyFen(text: string): string {
    try {
      const next = parseFen(text.trim());
      invalidate();
      setPosition(next);
      return '';
    } catch (cause) {
      return messageOf(cause);
    }
  }

  /** 把设备画面识别出的局面搬到虚拟棋盘上，并立即分析（和走子后自动分析一致）。 */
  function loadPosition(next: Position, options: { analyse?: boolean } = {}): void {
    invalidate();
    setPosition(next);
    // 对方走棋时不分析：只给我方出主意，也不会在棋盘上画出对方的推荐着法。
    if (options.analyse !== false) void runAnalysis(next, false);
  }

  function copyFen(): void {
    const clipboard = (navigator as Navigator & { clipboard?: Clipboard }).clipboard;
    if (!clipboard) return;
    void clipboard.writeText(formatFen(current.current.position)).catch(() => undefined);
  }

  const fen = formatFen(position);
  let bestMove: Move | null = null;
  if (analysis.result && analysis.result.fen === fen) {
    try {
      bestMove = parseUci(analysis.result.bestMove);
    } catch {
      bestMove = null;
    }
  }

  return {
    position,
    fen,
    settings,
    analysis,
    lastResult,
    bestMove,
    canAnalyse: kingsPresent(position) && analysis.status !== 'running',
    busy: analysis.status === 'running',
    setDepth,
    setMultipv,
    analyse,
    stop,
    applyFen,
    copyFen,
    loadPosition,
    saveExtra,
    saved,
  };
}

export type PikafishController = ReturnType<typeof usePikafish>;
