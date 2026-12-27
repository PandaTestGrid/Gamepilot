/**
 * AI 模型配置（项目级偏好）：设置里增删，会话框里切换。
 *
 * 只存在本地（localStorage），API Key 不会写进工程文件、也不进引擎进程配置；
 * 每次发消息时随请求传给引擎。模型名不设白名单 —— 任何 OpenAI 兼容服务、
 * 任意模型 ID（包括服务端自己的通配/自定义模型）都能用。
 */
import { create } from 'zustand';

import { normalizeReasoningEffort, type ReasoningEffort } from '@/lib/ai/reasoning';

export interface AiModelConfig {
  readonly id: string;
  /** 显示名（例如 "DeepSeek V3"） */
  readonly label: string;
  /** OpenAI 兼容 Base URL，例如 https://api.deepseek.com/v1 */
  readonly baseUrl: string;
  readonly apiKey: string;
  /** 模型 ID；留空 = 用服务端默认模型 */
  readonly model: string;
  /** 推理等级；缺省 = 跟随服务端 */
  readonly reasoningEffort?: ReasoningEffort;
  /** 直控记忆窗口（token）；缺省 = 保守的 32768 */
  readonly contextWindow?: number;
}

interface AiModelsState {
  readonly models: readonly AiModelConfig[];
  readonly activeId: string | null;
  readonly add: (model: Omit<AiModelConfig, 'id'>) => string;
  readonly update: (id: string, patch: Partial<Omit<AiModelConfig, 'id'>>) => void;
  readonly remove: (id: string) => void;
  readonly setActive: (id: string) => void;
  readonly setReasoningEffort: (id: string, effort: ReasoningEffort) => void;
  readonly active: () => AiModelConfig | null;
}

const STORAGE_KEY = 'gamepilot.ai-models.v1';

interface StoredState {
  models: AiModelConfig[];
  activeId: string | null;
}

function load(): StoredState {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return { models: [], activeId: null };
    }
    const parsed = JSON.parse(raw) as Partial<StoredState>;
    const models = Array.isArray(parsed.models)
      ? parsed.models
          .filter(
            (item): item is AiModelConfig =>
              Boolean(item) &&
              typeof item.id === 'string' &&
              typeof item.label === 'string' &&
              typeof item.baseUrl === 'string' &&
              typeof item.model === 'string',
          )
          .map((item) => ({
            ...item,
            reasoningEffort: normalizeReasoningEffort(item.reasoningEffort),
          }))
      : [];
    const activeId =
      parsed.activeId && models.some((item) => item.id === parsed.activeId)
        ? parsed.activeId
        : (models[0]?.id ?? null);
    return { models, activeId };
  } catch {
    return { models: [], activeId: null };
  }
}

function save(state: StoredState): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // 存不下也不影响本次会话
  }
}

let nextId = 1;

export const useAiModelsStore = create<AiModelsState>()((set, get) => {
  const initial = load();
  const persist = (models: readonly AiModelConfig[], activeId: string | null): void => {
    save({ models: [...models], activeId });
    set({ models, activeId });
  };
  return {
    models: initial.models,
    activeId: initial.activeId,
    add: (model) => {
      const id = `ai_${Date.now()}_${nextId++}`;
      const next = [
        ...get().models,
        { ...model, id, reasoningEffort: normalizeReasoningEffort(model.reasoningEffort) },
      ];
      persist(next, get().activeId ?? id);
      return id;
    },
    update: (id, patch) => {
      const next = get().models.map((item) => (item.id === id ? { ...item, ...patch } : item));
      persist(next, get().activeId);
    },
    remove: (id) => {
      const next = get().models.filter((item) => item.id !== id);
      const activeId = get().activeId === id ? (next[0]?.id ?? null) : get().activeId;
      persist(next, activeId);
    },
    setActive: (id) => {
      if (get().models.some((item) => item.id === id)) {
        persist(get().models, id);
      }
    },
    setReasoningEffort: (id, effort) => {
      if (get().models.some((item) => item.id === id)) {
        persist(
          get().models.map((item) =>
            item.id === id ? { ...item, reasoningEffort: normalizeReasoningEffort(effort) } : item,
          ),
          get().activeId,
        );
      }
    },
    active: () => {
      const { models, activeId } = get();
      return models.find((item) => item.id === activeId) ?? models[0] ?? null;
    },
  };
});
