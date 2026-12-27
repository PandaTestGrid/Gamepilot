/**
 * AI agent 运行参数（本地偏好）：工具调用轮数上限。
 *
 * 复杂任务（战斗里反复看画面 → 判断防守/攻击）需要更多轮；用户可自己调大。
 */
import { create } from 'zustand';

const STORAGE_KEY = 'gamepilot.ai-agent.v1';
export const DEFAULT_MAX_TOOL_TURNS = 8;
export const MIN_TOOL_TURNS = 1;
/** 0 = 不限轮数：一直跑到模型自己结束或用户手动停止。 */
export const UNLIMITED_TOOL_TURNS = 0;

function normalizeMaxTurns(value: number): number {
  if (!Number.isFinite(value)) {
    return DEFAULT_MAX_TOOL_TURNS;
  }
  return value <= UNLIMITED_TOOL_TURNS
    ? UNLIMITED_TOOL_TURNS
    : Math.max(MIN_TOOL_TURNS, Math.round(value));
}

function loadMaxTurns(): number {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === null || raw.trim() === '') {
      return DEFAULT_MAX_TOOL_TURNS;
    }
    return normalizeMaxTurns(Number(raw));
  } catch {
    return DEFAULT_MAX_TOOL_TURNS;
  }
}

interface AiAgentState {
  readonly maxToolTurns: number;
  readonly setMaxToolTurns: (value: number) => void;
}

export const useAiAgentStore = create<AiAgentState>()((set) => ({
  maxToolTurns: loadMaxTurns(),
  setMaxToolTurns: (value) => {
    const next = normalizeMaxTurns(value);
    try {
      window.localStorage.setItem(STORAGE_KEY, String(next));
    } catch {
      // 存不下也不影响本次会话
    }
    set({ maxToolTurns: next });
  },
}));
