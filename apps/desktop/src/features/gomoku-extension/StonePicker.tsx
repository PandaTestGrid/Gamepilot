import type { ReactNode } from 'react';

import type { Side } from './board';

/**
 * 黑 / 白二选一：直接点棋子。`label` 是读屏用的名字（「我方执」「轮到」），界面上只显示棋子和一个短标签。
 * `value` 为 null 表示还没有可选的值（整组不可点）。
 */
export function StonePicker({
  name,
  label,
  caption,
  value,
  disabled = false,
  onChange,
}: {
  name: string;
  label: string;
  caption: string;
  value: Side | null;
  disabled?: boolean;
  onChange: (side: Side) => void;
}): ReactNode {
  return (
    <fieldset className="gomoku-stones">
      <legend>{label}</legend>
      <span className="gomoku-stones-caption" aria-hidden="true">
        {caption}
      </span>
      {(['black', 'white'] as const).map((side) => (
        <label key={side} className={value === side ? 'is-on' : undefined} title={`${label}${side === 'black' ? '黑' : '白'}`}>
          <input
            type="radio"
            name={name}
            aria-label={`${label}${side === 'black' ? '黑' : '白'}`}
            checked={value === side}
            disabled={disabled}
            onChange={() => onChange(side)}
          />
          <span className={`gomoku-stone-icon is-${side}`} aria-hidden="true" />
        </label>
      ))}
    </fieldset>
  );
}
