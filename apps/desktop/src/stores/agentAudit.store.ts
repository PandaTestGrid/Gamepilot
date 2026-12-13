/**
 * 工具审计：每次工具调用记一条（工具名/权限/成败/耗时/摘要），本地保留最近 200 条。
 * 用于排查"AI 到底做了什么"，也是工具治理的可见性底座。
 */
import { create } from 'zustand';

const STORAGE_KEY = 'gamepilot.agent-audit.v1';
const MAX_ENTRIES = 200;

export interface AuditEntry {
  readonly id: string;
  readonly ts: number;
  readonly tool: string;
  readonly permission: string;
  readonly ok: boolean;
  readonly detail: string;
  readonly durationMs: number;
}

interface AuditState {
  readonly entries: readonly AuditEntry[];
  readonly record: (entry: Omit<AuditEntry, 'id' | 'ts'>) => void;
  readonly clear: () => void;
}

function load(): AuditEntry[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as AuditEntry[]) : [];
  } catch {
    return [];
  }
}

function persist(entries: readonly AuditEntry[]): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // 存不下不影响会话
  }
}

let nextId = Date.now();

export const useAgentAuditStore = create<AuditState>()((set, get) => ({
  entries: load(),
  record: (entry) => {
    const next = [{ ...entry, id: `audit_${nextId++}`, ts: Date.now() }, ...get().entries].slice(0, MAX_ENTRIES);
    set({ entries: next });
    persist(next);
  },
  clear: () => {
    set({ entries: [] });
    persist([]);
  },
}));
