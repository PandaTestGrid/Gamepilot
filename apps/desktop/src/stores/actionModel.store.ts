/**
 * 游戏操作模型配置（项目级偏好）：设置里编辑，运行/停止控制。
 *
 * 只存本地（localStorage），API Key 不进工程文件、也不进引擎进程配置；
 * 每次预测随请求传给引擎。和「AI 模型」是两套：那是聊天/工具代理，这是帧→动作策略模型。
 */
import { create } from 'zustand';

export interface ActionModelConfig {
  /** OpenAI 兼容 Base URL，例如 http://127.0.0.1:8001/v1 */
  readonly baseUrl: string;
  readonly apiKey: string;
  /** 模型 ID（GameScaling 服务固定为 gamescaling） */
  readonly model: string;
  /** 推理引擎模式：llamacpp（当前 GGUF 服务）/ vllm */
  readonly mode: 'llamacpp' | 'vllm';
  /** 游戏名（写进 system prompt） */
  readonly gameName: string;
  /** 游戏规则 + 画面说明（写进 system prompt 的 **Game Rules**） */
  readonly gameRules: string;
  /** 历史帧数（默认 5，即最多 6 张图） */
  readonly historyLen: number;
  readonly temperature: number;
  readonly maxTokens: number;
  /** 送给模型前把画面缩到最长边多少像素（越小越快；0 = 不缩放） */
  readonly maxSide: number;
}

interface ActionModelState {
  readonly config: ActionModelConfig;
  readonly running: boolean;
  /** 暂停：保留运行会话，但不取帧/推理/按键；继续后接着跑。 */
  readonly paused: boolean;
  readonly error: string | null;
  /** 最近一次模型返回并解析出的动作（用于界面展示键位） */
  readonly lastResult: ActionModelResult | null;
  /** 最近一次送给模型的当前帧（data URL，用于确认模型看的是哪张图） */
  readonly lastImage: string | null;
  /** 最近一次决策耗时（模型 HTTP 往返，ms） */
  readonly lastLatencyMs: number | null;
  /** 最近一次送给模型的画面尺寸 */
  readonly lastWidth: number;
  readonly lastHeight: number;
  readonly update: (patch: Partial<ActionModelConfig>) => void;
  readonly setRunning: (running: boolean) => void;
  readonly setPaused: (paused: boolean) => void;
  readonly setError: (error: string | null) => void;
  readonly setLastResult: (result: ActionModelResult | null) => void;
  readonly setLastImage: (image: string | null) => void;
  readonly setLastTiming: (latencyMs: number, width: number, height: number) => void;
}

/** 一次「帧 → 动作」预测的结果（原始输出 + 解析后的键位）。 */
export interface ActionModelResult {
  /** 模型返回的原始文本 */
  readonly raw: string;
  /** 规范化后的动作文本（写进历史、实际执行的那份） */
  readonly action: string;
  readonly mouse: readonly [number, number, number] | null;
  /** 6 组、每组 ≤4 个键（模型词表 token，如 W / J / LB） */
  readonly steps: readonly (readonly string[])[];
}

const STORAGE_KEY = 'gamepilot.action-model.v1';

export const DEFAULT_ACTION_CONFIG: ActionModelConfig = {
  baseUrl: 'http://127.0.0.1:8001/v1',
  apiKey: 'EMPTY',
  model: 'gamescaling',
  mode: 'llamacpp',
  gameName: '',
  gameRules: '',
  historyLen: 5,
  temperature: 1.0,
  maxTokens: 512,
  maxSide: 960,
};

function load(): ActionModelConfig {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return DEFAULT_ACTION_CONFIG;
    }
    const parsed = JSON.parse(raw) as Partial<ActionModelConfig>;
    return { ...DEFAULT_ACTION_CONFIG, ...parsed };
  } catch {
    return DEFAULT_ACTION_CONFIG;
  }
}

function save(config: ActionModelConfig): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  } catch {
    // 存不下也不影响本次会话
  }
}

export const useActionModelStore = create<ActionModelState>()((set, get) => ({
  config: load(),
  running: false,
  paused: false,
  error: null,
  lastResult: null,
  lastImage: null,
  lastLatencyMs: null,
  lastWidth: 0,
  lastHeight: 0,
  update: (patch) => {
    const next = { ...get().config, ...patch };
    save(next);
    set({ config: next });
  },
  setRunning: (running) => set({ running }),
  setPaused: (paused) => set({ paused }),
  setError: (error) => set({ error }),
  setLastResult: (lastResult) => set({ lastResult }),
  setLastImage: (lastImage) => set({ lastImage }),
  setLastTiming: (lastLatencyMs, lastWidth, lastHeight) => set({ lastLatencyMs, lastWidth, lastHeight }),
}));
