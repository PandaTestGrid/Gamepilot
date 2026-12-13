import { type ReactNode } from 'react';

import { DEFAULT_INFERENCE_PARAMS } from '@/lib/flow/flow-inference-params';
import { cn } from '@/lib/utils';
import { ModelComponentSelect } from './ModelComponentSelect';

export function InferenceStepFields({
  params,
  onPatch,
  compact = false,
  disabled = false,
}: {
  params: Record<string, unknown>;
  onPatch: (patch: Record<string, unknown>) => void;
  compact?: boolean;
  disabled?: boolean;
}): ReactNode {
  const inputClass = cn(
    'nodrag nopan w-full min-w-0 rounded-sm border border-line bg-canvas px-1.5 text-fg focus:border-brand focus:outline-none disabled:cursor-not-allowed disabled:opacity-60',
    compact ? 'h-5 text-[11px]' : 'h-6 text-badge',
  );
  const textValue = (key: 'component' | 'input' | 'output'): string =>
    typeof params[key] === 'string' ? params[key] : DEFAULT_INFERENCE_PARAMS[key];
  const patch = (value: Record<string, unknown>): void => {
    if (!disabled) onPatch(value);
  };

  return (
    <div
      className="nodrag nopan space-y-1.5"
      data-testid="inference-step-fields"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <ModelComponentSelect value={textValue('component')} disabled={disabled} className={inputClass}
        onChange={(component) => patch({ component })} />
      <label className="block space-y-0.5">
        <span className="text-faint">JSON 输入</span>
        <textarea
          className={cn(inputClass, 'nowheel h-auto resize-y py-1 font-mono')}
          rows={compact ? 3 : 5}
          spellCheck={false}
          value={textValue('input')}
          disabled={disabled}
          onChange={(event) => patch({ input: event.target.value })}
        />
      </label>
      <label className="block space-y-0.5">
        <span className="text-faint">结果变量</span>
        <input className={inputClass} value={textValue('output')} disabled={disabled}
          onChange={(event) => patch({ output: event.target.value })} />
      </label>
      <label className="block space-y-0.5">
        <span className="text-faint">超时 (ms)</span>
        <input
          className={inputClass}
          type="number"
          min={100}
          max={60000}
          step={1}
          value={typeof params.timeout_ms === 'number' ? params.timeout_ms : DEFAULT_INFERENCE_PARAMS.timeout_ms}
          disabled={disabled}
          onChange={(event) => {
            const raw = event.target.value;
            const value = raw === '' ? DEFAULT_INFERENCE_PARAMS.timeout_ms : Math.trunc(Number(raw));
            patch({ timeout_ms: Math.min(60000, Math.max(100, value)) });
          }}
        />
      </label>
    </div>
  );
}
