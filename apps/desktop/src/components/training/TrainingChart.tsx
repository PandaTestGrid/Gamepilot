/**
 * 实时训练曲线（纯 SVG，不引入任何 chart 库）。
 *
 * 系列按训练方法选择：
 *   - yolo：`loss`（左轴）+ `mAP50`（右轴）；
 *   - classifier：`loss` / `valLoss`（左轴）+ `accuracy` / `valAccuracy`（右轴，0~1）。
 * x 轴 = epoch。训练中由 progress 事件逐点追加（history 已按 epoch 去重）。
 *
 * 失败/取消时保留已经画出的曲线（数据由调用方传入，本组件只画）。
 */
import type { ReactNode } from 'react';

import type { TrainHistoryEntry, TrainMethod } from '@/lib/rpc';

const W = 360;
const H = 150;
const PAD = { left: 36, right: 40, top: 12, bottom: 20 };
const PLOT_W = W - PAD.left - PAD.right;
const PLOT_H = H - PAD.top - PAD.bottom;

type MetricKey = 'loss' | 'valLoss' | 'mAP50' | 'accuracy' | 'valAccuracy';

interface Series {
  readonly key: MetricKey;
  readonly axis: 'left' | 'right';
  readonly testId: string;
  readonly legend: string;
  readonly stroke: string;
  readonly fill: string;
  readonly dot: string;
  readonly dashed?: boolean;
}

const YOLO_SERIES: readonly Series[] = [
  { key: 'loss', axis: 'left', testId: 'chart-loss', legend: 'loss（左轴）', stroke: 'fill-none stroke-failed', fill: 'fill-failed', dot: 'bg-failed' },
  { key: 'mAP50', axis: 'right', testId: 'chart-map50', legend: 'mAP50（右轴）', stroke: 'fill-none stroke-brand', fill: 'fill-brand', dot: 'bg-brand' },
];

const CLASSIFIER_SERIES: readonly Series[] = [
  { key: 'loss', axis: 'left', testId: 'chart-loss', legend: 'loss', stroke: 'fill-none stroke-failed', fill: 'fill-failed', dot: 'bg-failed' },
  { key: 'valLoss', axis: 'left', testId: 'chart-val-loss', legend: 'val loss', stroke: 'fill-none stroke-pending', fill: 'fill-pending', dot: 'bg-pending', dashed: true },
  { key: 'accuracy', axis: 'right', testId: 'chart-accuracy', legend: 'acc', stroke: 'fill-none stroke-brand', fill: 'fill-brand', dot: 'bg-brand' },
  { key: 'valAccuracy', axis: 'right', testId: 'chart-val-accuracy', legend: 'val acc', stroke: 'fill-none stroke-confirmed', fill: 'fill-confirmed', dot: 'bg-confirmed', dashed: true },
];

export function TrainingChart({
  history,
  method = 'yolo',
}: {
  readonly history: readonly TrainHistoryEntry[];
  readonly method?: TrainMethod;
}): ReactNode {
  const classifier = method === 'classifier';
  const seriesList = classifier ? CLASSIFIER_SERIES : YOLO_SERIES;
  const points = [...history].sort((a, b) => a.epoch - b.epoch);
  const valuesOf = (key: MetricKey): Array<{ epoch: number; value: number }> =>
    points.flatMap((item) => {
      const value = item[key];
      return typeof value === 'number' && Number.isFinite(value) ? [{ epoch: item.epoch, value }] : [];
    });
  const data = seriesList.map((series) => ({ series, items: valuesOf(series.key) }));

  const epochs = points.map((item) => item.epoch);
  const minEpoch = epochs.length > 0 ? Math.min(...epochs) : 1;
  const maxEpoch = epochs.length > 1 ? Math.max(...epochs) : minEpoch + 1;

  const maxLoss = Math.max(
    1e-6,
    ...data.filter((entry) => entry.series.axis === 'left').flatMap((entry) => entry.items.map((item) => item.value)),
  );
  const maxRight = classifier
    ? 1
    : Math.max(0.2, ...data.filter((entry) => entry.series.axis === 'right').flatMap((entry) => entry.items.map((item) => item.value)));

  const xFor = (epoch: number): number =>
    PAD.left + (maxEpoch === minEpoch ? 0.5 : (epoch - minEpoch) / (maxEpoch - minEpoch)) * PLOT_W;
  const yFor = (axis: Series['axis'], value: number): number =>
    PAD.top + PLOT_H - (value / (axis === 'left' ? maxLoss : maxRight)) * PLOT_H;
  const polyline = (axis: Series['axis'], items: ReadonlyArray<{ epoch: number; value: number }>): string =>
    items.map((item) => `${xFor(item.epoch).toFixed(1)},${yFor(axis, item.value).toFixed(1)}`).join(' ');

  const current = points[points.length - 1];

  return (
    <section
      data-testid="training-chart"
      data-points={points.length}
      className="mt-3 flex flex-col gap-1 rounded-sm border border-line bg-raised/40 px-2 py-2 text-badge"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-fg">训练曲线</span>
        <span className="flex shrink-0 items-center gap-2 text-[10px] text-faint">
          {seriesList.map((series) => (
            <span key={series.key} className="flex items-center gap-1">
              <span className={`inline-block size-2 rounded-full ${series.dot}`} />
              {series.legend}
            </span>
          ))}
        </span>
      </div>

      {points.length === 0 ? (
        <p data-testid="training-chart-empty" className="py-6 text-center text-faint">
          还没有训练曲线（开始训练后按 epoch 实时绘制）
        </p>
      ) : (
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="h-[150px] w-full"
          role="img"
          aria-label={classifier ? '训练曲线：loss 与 accuracy 随 epoch 变化' : '训练曲线：loss 与 mAP50 随 epoch 变化'}
        >
          {/* 网格 + 轴 */}
          {[0, 0.5, 1].map((ratio) => (
            <line
              key={ratio}
              x1={PAD.left}
              y1={PAD.top + PLOT_H * ratio}
              x2={PAD.left + PLOT_W}
              y2={PAD.top + PLOT_H * ratio}
              className="stroke-line"
              strokeWidth={0.5}
              strokeDasharray="2 3"
            />
          ))}
          <line x1={PAD.left} y1={PAD.top} x2={PAD.left} y2={PAD.top + PLOT_H} className="stroke-line" strokeWidth={1} />
          <line
            x1={PAD.left + PLOT_W}
            y1={PAD.top}
            x2={PAD.left + PLOT_W}
            y2={PAD.top + PLOT_H}
            className="stroke-line"
            strokeWidth={1}
          />
          <line
            x1={PAD.left}
            y1={PAD.top + PLOT_H}
            x2={PAD.left + PLOT_W}
            y2={PAD.top + PLOT_H}
            className="stroke-line"
            strokeWidth={1}
          />

          {/* 左轴 loss / 右轴（mAP50 或 accuracy）刻度 */}
          <text x={PAD.left - 4} y={PAD.top + 6} textAnchor="end" className="fill-faint text-[9px]">
            {formatAxis(maxLoss)}
          </text>
          <text x={PAD.left - 4} y={PAD.top + PLOT_H + 3} textAnchor="end" className="fill-faint text-[9px]">
            0
          </text>
          <text x={PAD.left + PLOT_W + 4} y={PAD.top + 6} className="fill-faint text-[9px]">
            {maxRight.toFixed(1)}
          </text>
          <text x={PAD.left + PLOT_W + 4} y={PAD.top + PLOT_H + 3} className="fill-faint text-[9px]">
            0
          </text>
          <text x={PAD.left} y={H - 4} className="fill-faint text-[9px]">
            epoch {minEpoch}
          </text>
          <text x={PAD.left + PLOT_W} y={H - 4} textAnchor="end" className="fill-faint text-[9px]">
            epoch {maxEpoch}
          </text>

          {data.map(({ series, items }) =>
            items.length > 1 ? (
              <polyline
                key={`line-${series.key}`}
                data-testid={series.testId}
                points={polyline(series.axis, items)}
                className={series.stroke}
                strokeWidth={1.6}
                strokeLinejoin="round"
                strokeLinecap="round"
                strokeDasharray={series.dashed ? '4 3' : undefined}
              />
            ) : null,
          )}
          {data.flatMap(({ series, items }) =>
            items.map((item) => (
              <circle
                key={`${series.key}-${item.epoch}`}
                cx={xFor(item.epoch)}
                cy={yFor(series.axis, item.value)}
                r={1.8}
                className={series.fill}
              />
            )),
          )}
        </svg>
      )}

      <p data-testid="chart-current" className="text-[10px] text-dim">
        {classifier ? (
          <>
            当前 loss {formatValue(current?.loss)} · val loss {formatValue(current?.valLoss)} · acc{' '}
            {formatValue(current?.accuracy)} · val acc {formatValue(current?.valAccuracy)}
          </>
        ) : (
          <>
            当前 loss {formatValue(current?.loss)} · mAP50 {formatValue(current?.mAP50)} · mAP50-95{' '}
            {formatValue(current?.mAP50_95)}
          </>
        )}
      </p>
    </section>
  );
}

function formatAxis(value: number): string {
  return value >= 10 ? value.toFixed(0) : value.toFixed(2);
}

function formatValue(value: number | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(3) : '-';
}
