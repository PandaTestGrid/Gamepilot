import type { ReactNode } from 'react';

/**
 * 阈值滑杆：标题行在左、当前值在右，滑杆下方标刻度。
 *
 * 刻度只是位置提示，不参与取值；真实取值仍由 min/max/step 决定。
 */
export function ThresholdSlider({
  label,
  value,
  min,
  max,
  step,
  ticks,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  ticks: readonly number[];
  onChange: (value: number) => void;
}): ReactNode {
  return (
    <div className="threshold-field">
      <div className="threshold-head">
        <span>{label}</span>
        <output className="threshold-value" aria-label={`当前${label}`}>
          {value.toFixed(2)}
        </output>
      </div>
      <input
        className="threshold-range"
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.currentTarget.value))}
      />
      <div className="threshold-ticks" aria-hidden>
        {ticks.map((tick) => (
          <span key={tick} className={Math.abs(tick - value) < step / 2 ? 'on' : undefined}>
            {tick.toFixed(2)}
          </span>
        ))}
      </div>
    </div>
  );
}
