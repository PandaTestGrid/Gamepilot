/** 训练方法：检测 YOLO / 定位器 / 分类器（分段单选）。 */
import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

import { TARGET_OPTIONS, type TrainTarget } from './train-target';

export function TrainMethodForm({
  value,
  busy,
  partialClasses = false,
  onChange,
}: {
  readonly value: TrainTarget;
  readonly busy: boolean;
  /** 定位器只选了部分类别：未选类别会成为背景 */
  readonly partialClasses?: boolean;
  readonly onChange: (value: TrainTarget) => void;
}): ReactNode {
  return (
    <section data-testid="train-method-form" className="flex min-w-0 flex-col gap-2">
      <div role="radiogroup" aria-label="训练方法" className="grid grid-cols-3 gap-1">
        {TARGET_OPTIONS.map((option) => (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={value === option.value}
            data-testid={`train-method-${option.value}`}
            disabled={busy}
            onClick={() => onChange(option.value)}
            className={cn(
              'h-8 min-w-0 truncate rounded-sm border px-1 text-body disabled:opacity-40',
              value === option.value
                ? 'border-brand/50 bg-brand/10 text-brand'
                : 'border-line text-dim hover:bg-raised hover:text-fg',
            )}
          >
            {option.label}
          </button>
        ))}
      </div>
      {value === 'locator' && partialClasses ? (
        <p data-testid="train-method-partial" role="status" className="text-[10px] leading-snug text-pending">
          未选类别按背景处理
        </p>
      ) : null}
    </section>
  );
}
