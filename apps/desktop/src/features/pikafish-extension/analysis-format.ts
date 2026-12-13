import type { AnalysisScore } from './sdk';
import type { Color } from './types';

/** 引擎评分统一换算成红方视角：cp 显示带符号的小数，mate 显示「红方/黑方 N 步杀」。 */
export function formatScore(score: AnalysisScore, side: Color): string {
  if (score.type === 'mate') {
    const steps = Math.abs(score.value);
    const mating: Color = score.value >= 0 ? side : side === 'red' ? 'black' : 'red';
    return `${mating === 'red' ? '红方' : '黑方'} ${steps} 步杀`;
  }
  const redValue = side === 'red' ? score.value : -score.value;
  return `${redValue >= 0 ? '+' : '-'}${(Math.abs(redValue) / 100).toFixed(2)}`;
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

/** 评估条里红方的占比（0..1）：杀棋直接到头，其余按分差平滑过渡（400 分约 73%）。 */
export function redShare(score: AnalysisScore, side: Color): number {
  if (score.type === 'mate') {
    const mating: Color = score.value >= 0 ? side : side === 'red' ? 'black' : 'red';
    return mating === 'red' ? 1 : 0;
  }
  const redValue = side === 'red' ? score.value : -score.value;
  return 1 / (1 + Math.exp(-redValue / 400));
}
