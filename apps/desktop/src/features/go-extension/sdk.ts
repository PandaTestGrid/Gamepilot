/** 宿主给围棋面板的受限 SDK：只有白名单方法（storage / model.infer / vision.* / device.tap）。 */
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

/** 一手棋：落点，或虚着。 */
export type Move = Point | 'pass';

/** 一路候选变化（MultiPV）；胜率与目差都是黑方视角。 */
export interface AnalysisLine {
  multipv: number;
  move: Move;
  visits: number;
  winrate: number;
  scoreLead: number;
  pv: Move[];
}

/** 模型组件 `katago-go` 的推理结果。 */
export interface AnalysisResult {
  size: number;
  /** 回传的棋盘（size 行，`.` 空 `x` 黑 `o` 白），用来核对结果对应哪个局面。 */
  board: string[];
  side: 'black' | 'white';
  bestMove: Move;
  /** 黑方胜率 0..1。 */
  winrate: number;
  /** 黑方领先目数（正数=黑领先）。 */
  scoreLead: number;
  visits: number;
  timeMs: number;
  nps: number;
  lines: AnalysisLine[];
  engine: { name: string; network: string };
}

/** 仅开发预览兜底：宿主窗口会注入 window.gamepilot。 */
export function browserSdk(): ExtensionSdk {
  return (window as unknown as { gamepilot: ExtensionSdk }).gamepilot;
}
