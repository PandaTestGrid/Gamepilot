/** 持续框选样本开关：样本页签和模型训练的 YOLOE 模板区共用同一个入口。 */
import { Scan } from 'lucide-react';
import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

export function SampleCaptureToggle({
  active,
  disabled,
  onToggle,
  testId = 'yolo-sample-capture-toggle',
}: {
  readonly active: boolean;
  readonly disabled?: boolean;
  readonly onToggle?: () => void;
  readonly testId?: string;
}): ReactNode {
  return (
    <button
      type="button"
      data-testid={testId}
      aria-pressed={active}
      disabled={disabled || !onToggle}
      onClick={onToggle}
      title={active ? '结束持续框选样本' : '连续框选样本：框完一个接着框下一个'}
      className={cn(
        'flex h-6 shrink-0 items-center gap-1.5 rounded-sm border px-2 text-badge disabled:opacity-40',
        active
          ? 'border-brand/60 bg-brand/15 text-brand hover:bg-brand/20'
          : 'border-line bg-canvas text-dim hover:bg-raised hover:text-fg',
      )}
    >
      <Scan className="size-3" strokeWidth={1.75} />
      {active ? '结束框选' : '框选样本'}
    </button>
  );
}
