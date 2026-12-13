/**
 * 一行参数（仿 PS 调整面板）：标签 + 滑条 + 数值框，单行紧凑排列。
 *
 * `ramp` 给滑条铺一条渐变（黑白通道用「黑 → 本色 → 白」，色阶/阈值用黑白渐变），
 * 一眼看出这一行调的是哪个通道。
 */
import { type ReactNode } from 'react';

interface SliderRowProps {
  readonly label: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step?: number;
  readonly digits?: number;
  readonly ramp?: string;
  readonly onChange: (value: number) => void;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/** 细轨 + 小白柄（PS 手感）；轨道本身用外层 div 画，方便上渐变。 */
const SLIDER = [
  'relative h-4 w-full min-w-0 cursor-pointer appearance-none bg-transparent outline-none',
  '[&::-webkit-slider-runnable-track]:h-[3px] [&::-webkit-slider-runnable-track]:rounded-full [&::-webkit-slider-runnable-track]:bg-transparent',
  '[&::-webkit-slider-thumb]:mt-[-4.5px] [&::-webkit-slider-thumb]:size-3 [&::-webkit-slider-thumb]:appearance-none',
  '[&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border [&::-webkit-slider-thumb]:border-line',
  '[&::-webkit-slider-thumb]:bg-fg [&::-webkit-slider-thumb]:shadow-sm',
  'hover:[&::-webkit-slider-thumb]:bg-brand focus-visible:[&::-webkit-slider-thumb]:bg-brand',
  '[&::-moz-range-track]:h-[3px] [&::-moz-range-track]:rounded-full [&::-moz-range-track]:bg-transparent',
  '[&::-moz-range-thumb]:size-3 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border',
  '[&::-moz-range-thumb]:border-line [&::-moz-range-thumb]:bg-fg',
].join(' ');

export function SliderRow({
  label,
  value,
  min,
  max,
  step = 1,
  digits = 0,
  ramp,
  onChange,
}: SliderRowProps): ReactNode {
  return (
    <div className="flex h-6 items-center gap-2 rounded-sm pl-2 pr-2 text-badge hover:bg-raised/70">
      <span className="w-11 shrink-0 truncate text-dim">{label}</span>
      <div className="relative min-w-0 flex-1">
        {ramp ? (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-1/2 h-[3px] -translate-y-1/2 rounded-full"
            style={{ backgroundImage: ramp }}
          />
        ) : (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-1/2 h-[3px] -translate-y-1/2 rounded-full bg-line"
          />
        )}
        <input
          type="range"
          value={value}
          min={min}
          max={max}
          step={step}
          aria-label={label}
          onChange={(event) => onChange(Number(event.target.value))}
          className={SLIDER}
        />
      </div>
      <input
        type="number"
        value={digits > 0 ? Number(value.toFixed(digits)) : value}
        min={min}
        max={max}
        step={step}
        aria-label={`${label}数值`}
        onChange={(event) => onChange(clamp(Number(event.target.value), min, max))}
        className="h-6 w-12 shrink-0 rounded-[3px] border border-line bg-canvas text-center tabular-nums text-fg outline-none focus:border-brand"
      />
    </div>
  );
}