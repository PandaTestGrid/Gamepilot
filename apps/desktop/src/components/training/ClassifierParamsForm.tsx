/** 分类器专属参数：输入尺寸 / 颜色 / 外扩 / 增强（替换 YOLO 的「图像尺寸」）。 */
import type { ReactNode } from 'react';

import {
  CLASSIFIER_SIZES,
  parseSizeKey,
  sizeKey,
  type ClassifierFormValue,
} from './train-target';

const rowClass = 'grid min-w-0 grid-cols-[7rem_minmax(0,1fr)] items-center gap-2 text-badge text-dim';
const inputClass =
  'h-8 w-full min-w-0 shrink-0 rounded-sm border border-line bg-canvas px-2 text-body text-fg focus:border-brand focus:outline-none disabled:opacity-40';

const COLOR_OPTIONS: ReadonlyArray<{ value: ClassifierFormValue['color']; label: string }> = [
  { value: 'rgb', label: 'RGB' },
  { value: 'gray', label: '灰度' },
];
const PAD_OPTIONS = [0, 0.05, 0.1, 0.2, 0.3] as const;
const AUGMENT_OPTIONS: ReadonlyArray<{ value: ClassifierFormValue['augment']; label: string }> = [
  { value: 'standard', label: '标准' },
  { value: 'light', label: '轻度' },
  { value: 'none', label: '无' },
];

export function ClassifierParamsForm({
  value,
  busy,
  onChange,
}: {
  readonly value: ClassifierFormValue;
  readonly busy: boolean;
  readonly onChange: (value: ClassifierFormValue) => void;
}): ReactNode {
  return (
    <>
      <label className={rowClass}>
        <span className="shrink-0">输入尺寸</span>
        <select data-testid="train-clf-size" aria-label="输入尺寸" value={sizeKey(value.inputSize)} disabled={busy}
          onChange={(event) => onChange({ ...value, inputSize: parseSizeKey(event.target.value) })} className={inputClass}>
          <option value="auto">自动</option>
          {CLASSIFIER_SIZES.map((size) => (
            <option key={sizeKey(size)} value={sizeKey(size)}>{size[0]}×{size[1]}</option>
          ))}
        </select>
      </label>
      <label className={rowClass}>
        <span className="shrink-0">颜色</span>
        <select data-testid="train-clf-color" aria-label="颜色" value={value.color} disabled={busy}
          onChange={(event) => onChange({ ...value, color: event.target.value === 'gray' ? 'gray' : 'rgb' })} className={inputClass}>
          {COLOR_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      </label>
      <label className={rowClass}>
        <span className="shrink-0">外扩</span>
        <select data-testid="train-clf-pad" aria-label="外扩" value={value.pad} disabled={busy}
          onChange={(event) => onChange({ ...value, pad: Number(event.target.value) })} className={inputClass}>
          {PAD_OPTIONS.map((pad) => <option key={pad} value={pad}>{Math.round(pad * 100)}%</option>)}
        </select>
      </label>
      <label className={rowClass}>
        <span className="shrink-0">增强</span>
        <select data-testid="train-clf-augment" aria-label="增强" value={value.augment} disabled={busy}
          onChange={(event) => {
            const next = event.target.value;
            onChange({ ...value, augment: next === 'light' || next === 'none' ? next : 'standard' });
          }} className={inputClass}>
          {AUGMENT_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      </label>
    </>
  );
}
