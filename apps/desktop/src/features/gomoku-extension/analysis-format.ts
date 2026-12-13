import type { Side } from './board';
import type { AnalysisScore } from './sdk';

/** 评分换算成黑方视角的数值（引擎给的是轮到下棋一方的视角）。 */
function blackValue(score: AnalysisScore, side: Side): number {
  return side === 'black' ? score.value : -score.value;
}

/** cp 显示带符号的小数（黑方视角），mate 显示「黑方/白方 N 步杀」。 */
export function formatScore(score: AnalysisScore, side: Side): string {
  const value = blackValue(score, side);
  if (score.type === 'mate') return `${value >= 0 ? '黑方' : '白方'} ${Math.abs(value)} 步杀`;
  return `${value >= 0 ? '+' : '-'}${(Math.abs(value) / 100).toFixed(2)}`;
}

/** 评估条里黑方的占比（0..1）：杀棋直接到头，其余按分差平滑过渡（500 分约 73%）。 */
export function blackShare(score: AnalysisScore, side: Side): number {
  const value = blackValue(score, side);
  if (score.type === 'mate') return value >= 0 ? 1 : 0;
  return 1 / (1 + Math.exp(-value / 500));
}

export function formatNodes(nodes: number): string {
  if (!Number.isFinite(nodes) || nodes <= 0) return '0';
  if (nodes >= 1_000_000) return `${(nodes / 1_000_000).toFixed(1)}M`;
  if (nodes >= 1_000) return `${(nodes / 1_000).toFixed(1)}k`;
  return String(Math.round(nodes));
}

export function formatTime(timeMs: number): string {
  if (!Number.isFinite(timeMs) || timeMs <= 0) return '0s';
  return `${(timeMs / 1000).toFixed(1)}s`;
}
