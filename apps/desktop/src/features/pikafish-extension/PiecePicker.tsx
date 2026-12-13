import type { ReactNode } from 'react';

import type { Color } from './types';

const GLYPH: Record<Color, string> = { red: '帅', black: '将' };
const NAME: Record<Color, string> = { red: '红', black: '黑' };
const COLORS: readonly Color[] = ['red', 'black'];

/**
 * 红 / 黑二选一：用「帅」「将」两枚棋子表示，直接点棋子。
 * `label` 是读屏用的名字（「我方」「轮到」），界面上只显示棋子和一个短标签。
 * 不传 `onChange` 就是只读的指示（比如「我方」是识别出来的，不能手改）。
 */
export function PiecePicker({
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
  value: Color | null;
  disabled?: boolean;
  onChange?: (color: Color) => void;
}): ReactNode {
  if (!onChange) {
    return (
      <div className="pikafish-pieces" role="img" aria-label={value ? `${label}执${NAME[value]}` : `${label}未识别`}>
        <span className="pikafish-pieces-caption" aria-hidden="true">
          {caption}
        </span>
        {COLORS.map((color) => (
          <span key={color} className={value === color ? 'is-on' : undefined} aria-hidden="true">
            <span className={`pikafish-piece-icon is-${color}`}>{GLYPH[color]}</span>
          </span>
        ))}
      </div>
    );
  }
  return (
    <fieldset className="pikafish-pieces">
      <legend>{label}</legend>
      <span className="pikafish-pieces-caption" aria-hidden="true">
        {caption}
      </span>
      {COLORS.map((color) => (
        <label key={color} className={value === color ? 'is-on' : undefined} title={`${label}${NAME[color]}`}>
          <input
            type="radio"
            name={name}
            aria-label={`${label}${NAME[color]}`}
            checked={value === color}
            disabled={disabled}
            onChange={() => onChange(color)}
          />
          <span className={`pikafish-piece-icon is-${color}`} aria-hidden="true">
            {GLYPH[color]}
          </span>
        </label>
      ))}
    </fieldset>
  );
}
