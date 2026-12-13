import { useState } from 'react';
import { PerfChart } from './PerfChart';
import { PerfRangeBar } from './PerfRangeBar';
import { expandMetric } from './series-expand';
import { effectiveRange, mergeDomains, seriesDomain, toZoom, type XRange, type ZoomState } from './chart-logic';
import type { PerfChartSeries, PerfMetric } from './types';

/** Charts grouped by HappyPerf's metric group; only selected series metrics are drawn. */
export function PerfChartStack({
  metrics,
  selected,
  series,
}: {
  metrics: PerfMetric[];
  selected: string[];
  series: Record<string, PerfChartSeries>;
}) {
  const [zoom, setZoom] = useState<ZoomState | null>(null);
  const groups = new Map<string, PerfMetric[]>();
  for (const metric of metrics) {
    if (!selected.includes(metric.key) || metric.chart !== 'series') continue;
    const list = groups.get(metric.group) ?? [];
    list.push(metric);
    groups.set(metric.group, list);
  }
  // 还没有样本的分组先不占位；开始采集后按数据到达顺序出现。
  const charts = [...groups.entries()]
    .map(([group, items]) => ({ group, series: items.flatMap((metric) => expandMetric(metric, series)) }))
    .filter((chart) => chart.series.some((item) => item.points.length > 0))
    .slice(0, 8);
  const domain = mergeDomains(charts.map((chart) => seriesDomain(chart.series)));
  if (!charts.length || !domain) return <div className="min-w-0 flex-1" />;
  const range = effectiveRange(zoom, domain);
  const apply = (next: XRange | null): void => setZoom(next ? toZoom(next, domain) : null);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {/* 滚动的只有图表；范围条固定在下面。两边都预留滚动条槽，滑轨才能始终和绘图区对齐。 */}
      <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
        <div className="space-y-2 p-2">
          {charts.map((chart) => (
            <PerfChart key={chart.group} title={chart.group} series={chart.series} xRange={range ?? domain} onZoom={apply} />
          ))}
        </div>
      </div>
      <div className="shrink-0 overflow-y-hidden border-t border-line [scrollbar-gutter:stable]">
        <PerfRangeBar domain={domain} range={range} onChange={setZoom} />
      </div>
    </div>
  );
}
