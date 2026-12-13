/** 胜率（黑方视角）显示成整数百分比。 */
export function formatWinrate(winrate: number): string {
  return `${Math.round(Math.min(1, Math.max(0, winrate)) * 100)}%`;
}

/** 目差（黑方视角）：「黑 +3.5」「白 +2.0」，差不到 0.05 目显示「持平」。 */
export function formatLead(scoreLead: number): string {
  if (Math.abs(scoreLead) < 0.05) return '持平';
  return `${scoreLead > 0 ? '黑' : '白'} +${Math.abs(scoreLead).toFixed(1)}`;
}

export function formatVisits(visits: number): string {
  if (!Number.isFinite(visits) || visits <= 0) return '0';
  if (visits >= 1_000_000) return `${(visits / 1_000_000).toFixed(1)}M`;
  if (visits >= 1_000) return `${(visits / 1_000).toFixed(1)}k`;
  return String(Math.round(visits));
}

export function formatTime(timeMs: number): string {
  if (!Number.isFinite(timeMs) || timeMs <= 0) return '0s';
  return `${(timeMs / 1000).toFixed(1)}s`;
}
