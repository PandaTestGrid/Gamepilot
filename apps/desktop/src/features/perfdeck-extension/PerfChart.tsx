import { useEffect, useRef } from 'react';
import uPlot from 'uplot';
import 'uplot/dist/uPlot.min.css';
import { Y_AXIS_SIZE, Y_LABEL_SIZE, PLOT_PAD_RIGHT } from './chart-layout';
import { decimatePoints, formatAxisValues, formatTime, formatValue, nearestPoint, yRange, type XRange } from './chart-logic';
import type { PerfChartSeries } from './types';

const COLORS = [
  '#4ade80', '#60a5fa', '#f472b6', '#facc15', '#a78bfa', '#fb923c', '#22d3ee', '#f87171',
  '#a3e635', '#38bdf8', '#e879f9', '#fbbf24',
];
const SYNC_KEY = 'perfdeck';
const X_INCRS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];

function buildData(series: PerfChartSeries[], range: XRange, width: number): uPlot.AlignedData {
  // 原始点可能有几万个：按绘图区像素抽稀（保留每桶极值），避免长会话左侧曲线被裁掉。
  const drawn = series.map((item) => decimatePoints(item.points, range, Math.max(400, width * 2)));
  const xs = Array.from(new Set(drawn.flatMap((points) => points.map((point) => point[0])))).sort((a, b) => a - b);
  const maps = drawn.map((points) => new Map(points));
  return [xs, ...maps.map((map) => xs.map((x) => map.get(x) ?? null))] as uPlot.AlignedData;
}

function commonUnit(series: PerfChartSeries[]): string {
  const units = new Set(series.map((item) => item.unit ?? ''));
  return units.size === 1 ? ([...units][0] ?? '') : '';
}

/** Hover/click tooltip: time + the nearest known value of every series. */
function renderTip(tip: HTMLDivElement, x: number, series: PerfChartSeries[]): void {
  const head = document.createElement('div');
  head.className = 'mb-0.5 text-faint';
  head.textContent = formatTime(x);
  const rows = series.map((item, index) => {
    const row = document.createElement('div');
    row.className = 'flex items-center gap-1.5 whitespace-nowrap';
    const dot = document.createElement('i');
    dot.className = 'size-1.5 shrink-0 rounded-full';
    dot.style.background = COLORS[index % COLORS.length] ?? '#fff';
    const name = document.createElement('span');
    name.className = 'text-dim';
    name.textContent = item.label;
    const value = document.createElement('b');
    value.className = 'ml-auto pl-2 font-medium tabular-nums';
    value.textContent = formatValue(nearestPoint(item.points, x)?.[1]);
    row.append(dot, name, value);
    return row;
  });
  tip.replaceChildren(head, ...rows);
}

/**
 * One compact uPlot line chart; x is seconds since the first sample.
 * - 纵轴贴着可见数据（带刻度尺和单位）；
 * - 悬停出白色竖线 + 数据浮层，点击可固定，再点取消；
 * - 横向拖选缩放，双击还原；`xRange` 由外层滑轨/拖选统一控制，所有图表同步。
 */
export function PerfChart({
  title,
  series,
  xRange,
  onZoom,
  height = 150,
}: {
  title: string;
  series: PerfChartSeries[];
  xRange: XRange;
  onZoom: (range: XRange | null) => void;
  height?: number;
}) {
  const host = useRef<HTMLDivElement>(null);
  const plot = useRef<uPlot | null>(null);
  const seriesRef = useRef(series);
  const rangeRef = useRef<XRange>(xRange);
  const zoomRef = useRef(onZoom);
  const signature = series.map((item) => item.key).join('|');
  const hasData = series.some((item) => item.points.length > 0);
  const rangeMin = xRange[0];
  const rangeMax = xRange[1];

  useEffect(() => {
    seriesRef.current = series;
    zoomRef.current = onZoom;
  });

  useEffect(() => {
    const element = host.current;
    if (!element || !hasData) return;
    const width = Math.max(160, element.clientWidth);
    const unit = commonUnit(seriesRef.current);
    let tip: HTMLDivElement | null = null;

    const options: uPlot.Options = {
      width,
      height,
      padding: [10, PLOT_PAD_RIGHT, 0, 0],
      legend: { show: false },
      cursor: {
        x: true,
        y: false,
        lock: true,
        drag: { x: true, y: false, setScale: false },
        points: { show: true, size: 6, width: 1.5, stroke: '#18181b' },
        sync: { key: SYNC_KEY, setSeries: false },
      },
      scales: {
        x: {
          time: false,
          // 所有图表共用同一个横轴窗口（外层给），保证竖线/时间对得上。
          range: () => [rangeRef.current[0], Math.max(rangeRef.current[1], rangeRef.current[0] + 1)],
        },
        y: { range: (_u, dataMin, dataMax) => yRange(dataMin, dataMax) },
      },
      axes: [
        {
          stroke: '#a1a1aa',
          font: '11px system-ui, sans-serif',
          grid: { show: true, stroke: 'rgba(113,113,122,0.12)', width: 1 },
          ticks: { show: true, stroke: '#52525b', width: 1, size: 4 },
          space: 70,
          incrs: X_INCRS,
          values: (_u, splits) => splits.map((value) => formatTime(value)),
        },
        {
          stroke: '#a1a1aa',
          font: '11px system-ui, sans-serif',
          labelFont: '11px system-ui, sans-serif',
          // 始终预留单位栏：各图左边距一致，横轴/竖线才能上下对齐。
          label: unit || '\u00A0',
          labelSize: Y_LABEL_SIZE,
          grid: { show: true, stroke: 'rgba(113,113,122,0.22)', width: 1 },
          ticks: { show: true, stroke: '#52525b', width: 1, size: 4 },
          size: Y_AXIS_SIZE,
          space: 26,
          values: (_u, splits) => formatAxisValues(splits),
        },
      ],
      series: [
        { label: 't' },
        ...seriesRef.current.map((item, index) => ({
          label: item.label,
          stroke: COLORS[index % COLORS.length],
          width: 1.5,
          spanGaps: true,
          points: { show: false },
        })),
      ],
      hooks: {
        init: [
          (u) => {
            const line = u.root.querySelector<HTMLElement>('.u-cursor-x');
            if (line) line.style.borderRight = '1px solid rgba(255,255,255,0.9)';
            const select = u.root.querySelector<HTMLElement>('.u-select');
            if (select) select.style.background = 'rgba(96,165,250,0.22)';
            tip = document.createElement('div');
            tip.className =
              'pointer-events-none absolute top-1 z-10 hidden min-w-28 rounded-sm border border-line bg-panel/95 px-2 py-1 text-badge text-fg shadow-lg';
            u.over.appendChild(tip);
            u.over.addEventListener('dblclick', () => zoomRef.current(null));
          },
        ],
        setCursor: [
          (u) => {
            if (!tip) return;
            const idx = u.cursor.idx;
            const left = u.cursor.left;
            const x = idx == null ? null : u.data[0][idx];
            if (x == null || left == null || left < 0) {
              tip.style.display = 'none';
              return;
            }
            renderTip(tip, x, seriesRef.current);
            tip.style.display = 'block';
            const room = u.over.clientWidth - tip.offsetWidth - 12;
            tip.style.left = `${left > room ? left - tip.offsetWidth - 12 : left + 12}px`;
          },
        ],
        setSelect: [
          (u) => {
            const { left, width } = u.select;
            if (width < 6) return;
            const from = u.posToVal(left, 'x');
            const to = u.posToVal(left + width, 'x');
            u.setSelect({ left: 0, top: 0, width: 0, height: 0 }, false);
            zoomRef.current([Math.min(from, to), Math.max(from, to)]);
          },
        ],
      },
    };
    const instance = new uPlot(options, buildData(seriesRef.current, rangeRef.current, width), element);
    plot.current = instance;
    const observer = new ResizeObserver(() => {
      instance.setSize({ width: Math.max(160, element.clientWidth), height });
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      instance.destroy();
      plot.current = null;
    };
  }, [signature, height, hasData]);

  useEffect(() => {
    rangeRef.current = [rangeMin, rangeMax];
    plot.current?.setSize({ width: Math.max(160, host.current?.clientWidth ?? 0), height });
    plot.current?.setData(buildData(series, rangeRef.current, Math.max(160, host.current?.clientWidth ?? 0)));
  }, [series, rangeMin, rangeMax]);

  return (
    <section className="rounded-sm border border-line bg-panel">
      <header className="flex items-center gap-2 border-b border-line px-2 py-1">
        <span className="text-badge text-fg">{title}</span>
        <span className="flex flex-wrap items-center gap-2 text-badge text-faint">
          {series.map((item, index) => (
            <span key={item.key} className="inline-flex items-center gap-1">
              <i className="size-1.5 rounded-full" style={{ background: COLORS[index % COLORS.length] }} />
              {item.label}
            </span>
          ))}
        </span>
      </header>
      <div ref={host} className="min-h-[64px]" />
    </section>
  );
}
