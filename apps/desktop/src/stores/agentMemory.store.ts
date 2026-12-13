/**
 * Agent 记忆 + 评测记录（本地持久化）。
 *
 * - `notes`：游戏相关的长期记忆（按钮位置、路线、BOSS 机制、失败原因），AI 用 remember/recall 读写；
 * - `evaluations`：同一工作流跑 N 次的结果（成功率/耗时/失败步骤），改流程后用来回归对比。
 */
import { create } from 'zustand';

const STORAGE_KEY = 'gamepilot.agent-memory.v1';
const MAX_NOTES = 100;
const MAX_EVALS = 50;

export interface MemoryNote {
  readonly id: string;
  readonly key: string;
  readonly value: string;
  readonly updatedAt: number;
}

export interface EvalRun {
  readonly ok: boolean;
  readonly ms: number;
  readonly steps: number;
  readonly error: string;
}

export interface EvaluationRecord {
  readonly id: string;
  readonly workflowRoot: string;
  readonly runs: number;
  readonly success: number;
  readonly avgMs: number;
  readonly results: readonly EvalRun[];
  readonly createdAt: number;
}

interface AgentMemoryState {
  readonly notes: readonly MemoryNote[];
  readonly evaluations: readonly EvaluationRecord[];
  readonly remember: (key: string, value: string) => void;
  readonly forget: (key: string) => void;
  readonly recall: (query: string) => readonly MemoryNote[];
  readonly addEvaluation: (record: Omit<EvaluationRecord, 'id' | 'createdAt'>) => void;
  readonly clear: () => void;
}

interface Persisted {
  readonly notes?: readonly MemoryNote[];
  readonly evaluations?: readonly EvaluationRecord[];
}

function load(): Required<Persisted> {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return { notes: [], evaluations: [] };
    }
    const parsed = JSON.parse(raw) as Persisted;
    return {
      notes: Array.isArray(parsed.notes) ? parsed.notes : [],
      evaluations: Array.isArray(parsed.evaluations) ? parsed.evaluations : [],
    };
  } catch {
    return { notes: [], evaluations: [] };
  }
}

function persist(notes: readonly MemoryNote[], evaluations: readonly EvaluationRecord[]): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ notes, evaluations }));
  } catch {
    // 存不下不影响当前会话
  }
}

const initial = load();
let nextId = Date.now();

export const useAgentMemoryStore = create<AgentMemoryState>()((set, get) => {
  const save = (): void => persist(get().notes, get().evaluations);

  return {
    notes: initial.notes,
    evaluations: initial.evaluations,

    remember: (key, value) => {
      const trimmedKey = key.trim();
      if (!trimmedKey) {
        return;
      }
      const existing = get().notes.find((note) => note.key === trimmedKey);
      const next = existing
        ? get().notes.map((note) =>
            note.key === trimmedKey ? { ...note, value: value.trim(), updatedAt: Date.now() } : note,
          )
        : [
            { id: `note_${nextId++}`, key: trimmedKey, value: value.trim(), updatedAt: Date.now() },
            ...get().notes,
          ].slice(0, MAX_NOTES);
      set({ notes: next });
      save();
    },

    forget: (key) => {
      set({ notes: get().notes.filter((note) => note.key !== key.trim()) });
      save();
    },

    recall: (query) => {
      const keyword = query.trim().toLowerCase();
      if (!keyword) {
        return get().notes;
      }
      return get().notes.filter(
        (note) => note.key.toLowerCase().includes(keyword) || note.value.toLowerCase().includes(keyword),
      );
    },

    addEvaluation: (record) => {
      const next = [
        { ...record, id: `eval_${nextId++}`, createdAt: Date.now() },
        ...get().evaluations,
      ].slice(0, MAX_EVALS);
      set({ evaluations: next });
      save();
    },

    clear: () => {
      set({ notes: [], evaluations: [] });
      save();
    },
  };
});
