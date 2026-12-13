/** 宿主给五子棋面板的受限 SDK：只有白名单方法（storage / model.infer / vision.* / device.tap）。 */
export interface Device {
  id: string;
  name: string;
}

export interface ExtensionSdk {
  context: { device: Device | null };
  invoke(method: string, params?: Record<string, unknown>): Promise<unknown>;
  onContextChanged(callback: (context: { device: Device | null }) => void): () => void;
}

/** 落点：0 起，x 是列（自左），y 是行（自上）。 */
export interface Point {
  x: number;
  y: number;
}

/** 评分（轮到下棋一方的视角）：cp 为厘子，mate 为步数（正数=该方杀棋）。 */
export interface AnalysisScore {
  type: 'cp' | 'mate';
  value: number;
}

/** 一路候选变化（MultiPV）。 */
export interface AnalysisLine {
  multipv: number;
  depth: number;
  score: AnalysisScore;
  pv: Point[];
}

/** 模型组件 `rapfi-gomoku` 的推理结果。 */
export interface AnalysisResult {
  /** 回传的棋盘（15 行，`.` 空 `x` 黑 `o` 白），用来核对结果对应哪个局面。 */
  board: string[];
  side: 'black' | 'white';
  bestMove: Point;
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
