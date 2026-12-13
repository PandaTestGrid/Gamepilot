/**
 * 本地 YOLOE 的检测参数：直接铺在 AI 标注对话框的空白区里。
 * 不塞进右栏类别，也不做成弹层——那里本来就空着。
 */
import type { ReactNode } from 'react';
import { Crosshair, X } from 'lucide-react';

import { YoloRoiPreview } from '@/features/device/yolo/YoloRoiPreview';
import type { YoloSettingsPanelProps } from '@/features/device/yolo/YoloSettingsPanel';
import { cn } from '@/lib/utils';

const IMGSZ_OPTIONS = [
  { value: 480, label: '480 · 快' },
  { value: 640, label: '640 · 快' },
  { value: 960, label: '960 · 稳' },
  { value: 1280, label: '1280 · 稳' },
] as const;
const TILE_OPTIONS = [480, 640, 960] as const;

const RANGE = 'h-1 w-full min-w-0 cursor-pointer accent-[var(--brand)] disabled:cursor-not-allowed disabled:opacity-40';
const SELECT =
  'h-7 w-full min-w-0 rounded-sm border border-line bg-canvas px-2 text-badge text-fg focus:border-brand focus:outline-none disabled:opacity-40';

/** 一行参数：标题 + 当前值，下面是控件。 */
function Field({
  label,
  value,
  children,
}: {
  readonly label: string;
  readonly value?: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <label className="flex min-w-0 flex-col gap-1.5">
      <span className="flex items-baseline justify-between gap-2 text-badge">
        <span className="text-dim">{label}</span>
        {value ? <span className="tabular-nums text-fg">{value}</span> : null}
      </span>
      {children}
    </label>
  );
}

export function YoloeParamsPanel({
  props,
}: {
  readonly props: YoloSettingsPanelProps;
}): ReactNode {
  const {
    conf,
    setConf,
    iou,
    setIou,
    imgsz,
    setImgsz,
    tile,
    setTile,
    tileSize,
    setTileSize,
    search,
    setSearch,
    roi,
    setRoi,
    onStartRoi,
    roiModeActive,
    roiResolution,
    running,
    assistBusy = false,
  } = props;
  // 检测中也能调阈值/分辨率：改完立即用新参数重跑一次（参数走 ref，不会卡住循环）。
  const busy = assistBusy;

  return (
    <div data-testid="vision-yoloe-params" className="flex flex-col gap-5 text-badge">
      <section className="flex flex-col gap-1">
        <h3 className="text-body font-medium text-fg">检测参数</h3>
        <p className="text-badge text-faint">本地 YOLOE 推理参数，下一次标注直接生效</p>
      </section>

      <div className="flex flex-col gap-4">
        <Field label="置信度" value={conf.toFixed(2)}>
          <input
            type="range"
            aria-label="置信度阈值"
            min={0.05}
            max={0.95}
            step={0.01}
            value={conf}
            disabled={busy}
            onChange={(event) => setConf(Number(event.target.value))}
            className={RANGE}
          />
        </Field>
        <Field label="预览去重 IoU" value={iou.toFixed(2)}>
          <input
            type="range"
            aria-label="NMS IoU"
            min={0.1}
            max={0.9}
            step={0.01}
            value={iou}
            disabled={busy}
            onChange={(event) => setIou(Number(event.target.value))}
            className={RANGE}
          />
        </Field>
        <Field label="推荐分辨率">
          <select
            aria-label="推荐分辨率"
            value={imgsz}
            disabled={busy}
            onChange={(event) => setImgsz(Number(event.target.value))}
            className={SELECT}
          >
            {IMGSZ_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </Field>
      </div>

      <div className="flex flex-col gap-3 border-t border-line pt-4">
        <div className="flex min-w-0 items-center justify-between gap-3">
          <label className="flex min-w-0 cursor-pointer items-center gap-2 text-dim">
            <input
              type="checkbox"
              aria-label="分块检测"
              checked={tile}
              disabled={busy}
              onChange={(event) => setTile(event.target.checked)}
              className="size-3 shrink-0 accent-[var(--brand)]"
            />
            分块检测
          </label>
          <select
            aria-label="块大小"
            value={tileSize}
            disabled={busy || !tile}
            onChange={(event) => setTileSize(Number(event.target.value))}
            className="h-6 w-24 min-w-0 rounded-sm border border-line bg-canvas px-1.5 text-badge text-fg focus:border-brand focus:outline-none disabled:opacity-40"
          >
            {TILE_OPTIONS.map((size) => (
              <option key={size} value={size}>
                块 {size}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="text-badge text-dim">搜索范围</span>
          <div className="flex h-7 rounded-sm border border-line bg-canvas p-0.5" role="group" aria-label="搜索范围">
            {(['region', 'full'] as const).map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={search === value}
                disabled={busy}
                onClick={() => setSearch(value)}
                className={cn(
                  'flex-1 rounded-[2px] text-badge transition-colors disabled:opacity-40',
                  search === value ? 'bg-raised text-fg' : 'text-dim hover:text-fg',
                )}
              >
                {value === 'region' ? '默认区域' : '全屏'}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="flex flex-col gap-2 border-t border-line pt-4">
        <span className="text-badge text-dim">ROI</span>
        <YoloRoiPreview roi={roi ?? null} resolution={roiResolution ?? null} />
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            aria-label="标记 ROI"
            aria-pressed={roiModeActive}
            disabled={busy || running}
            onClick={onStartRoi}
            className={cn(
              'flex h-7 items-center gap-1.5 rounded-sm border px-2.5 text-badge disabled:opacity-40',
              roiModeActive
                ? 'border-brand/60 bg-brand/15 text-brand'
                : 'border-line text-dim hover:bg-raised hover:text-fg',
            )}
          >
            <Crosshair className="size-3.5" strokeWidth={1.75} />
            {roiModeActive ? '在画面上框选…' : roi ? '重画 ROI' : '标记 ROI'}
          </button>
          {roi ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => setRoi(null)}
              className="flex h-7 items-center gap-1.5 rounded-sm border border-line px-2.5 text-badge text-dim hover:bg-raised hover:text-fg disabled:opacity-40"
            >
              <X className="size-3.5" strokeWidth={1.75} />
              清除 ROI
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
