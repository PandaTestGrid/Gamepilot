import type { PerfChartSeries, PerfMetric } from './types';

/** 聚合项展开成各核曲线（`cpu_core:CPU Core Usage:Core 3` → 「Core 3」，按核号排序）；普通项就是自己。 */
export function expandMetric(metric: PerfMetric, series: Record<string, PerfChartSeries>): PerfChartSeries[] {
  if (!metric.dynamic) {
    return [
      {
        key: metric.key,
        label: metric.unit ? `${metric.label} (${metric.unit})` : metric.label,
        unit: metric.unit,
        points: series[metric.key]?.points ?? [],
      },
    ];
  }
  const prefix = `${metric.key}:`;
  const core = (key: string): number => Number(/(\d+)$/.exec(key)?.[1] ?? 0);
  return Object.keys(series)
    .filter((key) => key.startsWith(prefix))
    .sort((a, b) => core(a) - core(b))
    .map((key) => ({
      key,
      label: key.slice(key.lastIndexOf(':') + 1),
      unit: metric.unit,
      points: series[key]?.points ?? [],
    }));
}
