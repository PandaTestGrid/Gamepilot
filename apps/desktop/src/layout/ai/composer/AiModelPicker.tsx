/**
 * AI 会话输入区的模型切换器：点开浮层 = 模型列表 + 推理等级（可关闭思考）。
 */
import { Check, ChevronDown } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';

import {
  REASONING_EFFORT_OPTIONS,
  normalizeReasoningEffort,
  reasoningEffortLabel,
  type ReasoningEffort,
} from '@/lib/ai/reasoning';
import { cn } from '@/lib/utils';
import type { AiModelConfig } from '@/stores/aiModels.store';

const optionCls =
  'flex w-full items-center gap-1.5 rounded-sm px-1.5 py-1 text-left text-[10px] text-dim hover:bg-raised hover:text-fg';

export function AiModelPicker({
  models,
  activeId,
  effort,
  onSelectModel,
  onSelectEffort,
}: {
  readonly models: readonly AiModelConfig[];
  readonly activeId: string | null;
  readonly effort: ReasoningEffort | undefined;
  readonly onSelectModel: (id: string) => void;
  readonly onSelectEffort: (effort: ReasoningEffort) => void;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const activeModel = models.find((model) => model.id === activeId) ?? models[0] ?? null;
  const current = normalizeReasoningEffort(effort);

  useEffect(() => {
    if (!open) {
      return;
    }
    const onPointerDown = (event: PointerEvent): void => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  if (!activeModel) {
    return null;
  }

  return (
    <div ref={rootRef} className="relative ml-auto min-w-0">
      <button
        type="button"
        data-testid="ai-model-select"
        aria-haspopup="menu"
        aria-expanded={open}
        title={`${activeModel.label} · 推理等级 ${reasoningEffortLabel(current)}`}
        onClick={() => setOpen((value) => !value)}
        className="flex max-w-[11rem] min-w-0 items-center gap-1 rounded-sm border border-line bg-canvas px-1 py-0.5 text-[10px] text-dim hover:text-fg"
      >
        <span className="min-w-0 truncate">{activeModel.label}</span>
        {current !== 'auto' ? (
          <span className="shrink-0 text-faint">{reasoningEffortLabel(current)}</span>
        ) : null}
        <ChevronDown className={cn('size-3 shrink-0', open && 'rotate-180')} />
      </button>
      {open ? (
        <div
          role="menu"
          data-testid="ai-model-menu"
          aria-label="模型与推理等级"
          className="absolute right-0 bottom-full z-30 mb-1 w-52 rounded-sm border border-line bg-panel p-1 shadow-lg"
        >
          <p className="px-1.5 py-0.5 text-[10px] text-faint">模型</p>
          {models.map((model) => {
            const checked = model.id === activeModel.id;
            return (
              <button
                key={model.id}
                type="button"
                role="menuitemradio"
                aria-checked={checked}
                onClick={() => {
                  onSelectModel(model.id);
                  setOpen(false);
                }}
                className={cn(optionCls, checked && 'text-fg')}
              >
                <span className="min-w-0 flex-1 truncate">{model.label}</span>
                {checked ? <Check className="size-3 shrink-0 text-brand" /> : null}
              </button>
            );
          })}
          <div className="my-1 border-t border-line" />
          <p className="px-1.5 py-0.5 text-[10px] text-faint">推理等级</p>
          {REASONING_EFFORT_OPTIONS.map((option) => {
            const checked = option.value === current;
            return (
              <button
                key={option.value}
                type="button"
                role="menuitemradio"
                aria-checked={checked}
                onClick={() => {
                  onSelectEffort(option.value);
                  setOpen(false);
                }}
                className={cn(optionCls, checked && 'text-fg')}
              >
                <span className="min-w-0 flex-1 truncate">{option.label}</span>
                {checked ? <Check className="size-3 shrink-0 text-brand" /> : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
