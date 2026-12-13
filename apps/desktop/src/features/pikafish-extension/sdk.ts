/** 宿主给 Pikafish 面板的受限 SDK：只有白名单方法（storage / model.infer）。 */
export interface Device {
  id: string;
  name: string;
}

export interface ExtensionSdk {
  context: { device: Device | null };
  invoke(method: string, params?: Record<string, unknown>): Promise<unknown>;
  onContextChanged(callback: (context: { device: Device | null }) => void): () => void;
}

/** UCI 评分：cp 为厘兵，mate 为步数（正数=行棋方将杀）。 */
export interface AnalysisScore {
  type: 'cp' | 'mate';
  value: number;
}

/** 一路候选变化（MultiPV）。 */
export interface AnalysisLine {
  multipv: number;
  depth: number;
  seldepth: number;
  score: AnalysisScore;
  pv: string[];
}

/** 模型组件 `pikafish-uci` 的推理结果（行棋方视角）。 */
export interface AnalysisResult {
  fen: string;
  bestMove: string;
  ponder?: string;
  depth: number;
  seldepth: number;
  nodes: number;
  nps: number;
  timeMs: number;
  score: AnalysisScore;
  lines: AnalysisLine[];
  engine: { name: string };
}

/** 仅开发预览兜底：宿主窗口会注入 window.gamepilot。 */
export function browserSdk(): ExtensionSdk {
  return (window as unknown as { gamepilot: ExtensionSdk }).gamepilot;
}
