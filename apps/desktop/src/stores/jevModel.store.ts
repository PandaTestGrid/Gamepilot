/**
 * Jev 模型配置（本机偏好）：设置里编辑。
 *
 * 和「AI 模型 / 操作模型」一样只存 localStorage，API Key 不进工程文件、不进工作流；
 * 运行 Jev 时随 `jev.run.start` 一次性传给引擎。默认指向公司 tokenapi 代理。
 */
import { create } from 'zustand';

export interface JevModelConfig {
  /** TypeSafe 兼容的 System One 端点 */
  readonly baseUrl: string;
  readonly apiKey: string;
  /** 模型 ID，例如 typesafe/jev-1.14.0 */
  readonly model: string;
}

interface JevModelState {
  readonly config: JevModelConfig;
  readonly update: (patch: Partial<JevModelConfig>) => void;
}

const STORAGE_KEY = 'gamepilot.jev-model.v1';

export const DEFAULT_JEV_CONFIG: JevModelConfig = {
  baseUrl: 'https://tokenapi.happyelements.net/v1/systemone',
  apiKey: '',
  model: 'typesafe/jev-1.14.0',
};

function load(): JevModelConfig {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return DEFAULT_JEV_CONFIG;
    }
    const parsed = JSON.parse(raw) as Partial<JevModelConfig>;
    return { ...DEFAULT_JEV_CONFIG, ...parsed };
  } catch {
    return DEFAULT_JEV_CONFIG;
  }
}

function save(config: JevModelConfig): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  } catch {
    // 存不下也不影响本次会话
  }
}

export const useJevModelStore = create<JevModelState>()((set, get) => ({
  config: load(),
  update: (patch) => {
    const next = { ...get().config, ...patch };
    save(next);
    set({ config: next });
  },
}));
