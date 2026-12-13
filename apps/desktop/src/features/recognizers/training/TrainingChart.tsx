/**
 * 实时训练曲线（纯 SVG，不引入任何 chart 库）。
 *
 * 双指标：
 *   - `loss`（左轴，红色系）—— 越低越好；
 *   - `mAP50`（右轴，品牌色）—— 越高越好；
 * x 轴 = epoch。训练中由 progress 事件逐点追加（history 已按 epoch 去重）。
 *
 * 失败/取消时保留已经画出的曲线（数据由调用方传入，本组件只画）。
 */
import type { ReactNode } from 'react';

import type { TrainHistoryEntry } from '@/lib/rpc';

const W = 360;
const H = 150;
const PAD = { left: 36, right: 40, top: 12, bottom: 20 };
const PLOT_W = W - PAD.left - PAD.right;
const PLOT_H = H - PAD.top - PAD.bottom;

export function TrainingChart({
  history,
}: {
  readonly history: readonly TrainHistoryEntry[];
}): ReactNode {
  const points = [...history].sort((a, b) => a.epoch - b.epoch);
  const withLoss = points.filter((item) => typeof item.loss === 'number');
  const withMap = points.filter((item) => typeof item.mAP50 === 'number');

  const epochs = points.map((item) => item.epoch);
  const minEpoch = epochs.length > 0 ? Math.min(...epochs) : 1;
  const maxEpoch = epochs.length > 1 ? Math.max(...epochs) : minEpoch + 1;

  const maxLoss = Math.max(1e-6, ...withLoss.map((item) => item.loss ?? 0));
  const maxMap = Math.max(0.2, ...withMap.map((item) => item.mAP50 ?? 0));

  const xFor = (epoch: number): number =>
    PAD.left + (maxEpoch === minEpoch ? 0.5 : (epoch - minEpoch) / (maxEpoch - minEpoch)) * PLOT_W;
  const lossY = (loss: number): number => PAD.top + PLOT_H - (loss / maxLoss) * PLOT_H;
  const mapY = (map: number): number => PAD.top + PLOT_H - (map / maxMap) * PLOT_H;
  const polyline = (items: ReadonlyArray<{ epoch: number; value: number }>, yFor: (v: number) => number): string =>
    items.map((item) => `${xFor(item.epoch).toFixed(1)},${yFor(item.value).toFixed(1)}`).join(' ');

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
          <span className="flex items-center gap-1">
            <span className="inline-block size-2 rounded-full bg-failed" />
            loss（左轴）
          </span>
          <span className="flex items-center gap-1">
            <span className="inline-block size-2 rounded-full bg-brand" />
            mAP50（右轴）
          </span>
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
          aria-label="训练曲线：loss 与 mAP50 随 epoch 变化"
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

          {/* 左轴 loss / 右轴 mAP50 刻度 */}
          <text x={PAD.left - 4} y={PAD.top + 6} textAnchor="end" className="fill-faint text-[9px]">
            {formatAxis(maxLoss)}
          </text>
          <text x={PAD.left - 4} y={PAD.top + PLOT_H + 3} textAnchor="end" className="fill-faint text-[9px]">
            0
          </text>
          <text x={PAD.left + PLOT_W + 4} y={PAD.top + 6} className="fill-faint text-[9px]">
            {maxMap.toFixed(1)}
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

          {withLoss.length > 1 ? (
            <polyline
              data-testid="chart-loss"
              points={polyline(
                withLoss.map((item) => ({ epoch: item.epoch, value: item.loss ?? 0 })),
                lossY,
              )}
              className="fill-none stroke-failed"
              strokeWidth={1.6}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          ) : null}
          {withMap.length > 1 ? (
            <polyline
              data-testid="chart-map50"
              points={polyline(
                withMap.map((item) => ({ epoch: item.epoch, value: item.mAP50 ?? 0 })),
                mapY,
              )}
              className="fill-none stroke-brand"
              strokeWidth={1.6}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          ) : null}
          {withLoss.map((item) => (
            <circle
              key={`loss-${item.epoch}`}
              cx={xFor(item.epoch)}
              cy={lossY(item.loss ?? 0)}
              r={1.8}
              className="fill-failed"
            />
          ))}
          {withMap.map((item) => (
            <circle
              key={`map-${item.epoch}`}
              cx={xFor(item.epoch)}
              cy={mapY(item.mAP50 ?? 0)}
              r={1.8}
              className="fill-brand"
            />
          ))}
        </svg>
      )}

      <p data-testid="chart-current" className="text-[10px] text-dim">
        当前 loss {formatValue(current?.loss)} · mAP50 {formatValue(current?.mAP50)} · mAP50-95{' '}
        {formatValue(current?.mAP50_95)}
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
