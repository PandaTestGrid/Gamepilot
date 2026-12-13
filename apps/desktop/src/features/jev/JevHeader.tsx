/**
 * Jev 面板头部：目标 / 识别器多选 / 决策间隔 / 置信度 / 最大步数。
 *
 * **运行/停止不在面板里**：和其它类型一样注册到主编辑区顶部工具条（`WorkflowRunControl`）。
 * 运行不可用的原因仍在这里提示（没设备 / 没配置 Key / 正在读状态），
 * 没配 Key 时给可点击的「去设置 → AI 自动」入口。
 */
import { type ReactNode } from 'react';

import type { JevMeta } from '@/lib/jev/jev-compile';
import { cn } from '@/lib/utils';

const inputClass =
  'h-6 rounded-sm border border-line bg-canvas px-1.5 text-badge text-fg focus:border-brand focus:outline-none';

function NumberField({
  label,
  ariaLabel,
  value,
  min,
  max,
  step,
  disabled,
  onChange,
}: {
  label: string;
  ariaLabel: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  disabled: boolean;
  onChange: (value: number) => void;
}): ReactNode {
  return (
    <label className="flex items-center gap-1 text-[10px] text-faint">
      {label}
      <input
        aria-label={ariaLabel}
        type="number"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(event) => {
          const parsed = Number(event.target.value);
          if (Number.isFinite(parsed)) {
            onChange(parsed);
          }
        }}
        className={cn(inputClass, 'w-16')}
      />
    </label>
  );
}

export interface JevHeaderProps {
  readonly meta: JevMeta;
  readonly recognizerLabels: readonly string[];
  readonly locked: boolean;
  readonly running: boolean;
  readonly step?: number;
  readonly missingKey: boolean;
  /** 最近一次执行的动作（画布上也在高亮同一块） */
  readonly lastAction?: string | null;
  readonly runDisabledReason: string | null;
  readonly onUpdateMeta: (patch: Partial<JevMeta>) => void;
  readonly onOpenSettings: () => void;
}

export function JevHeader({
  meta,
  recognizerLabels,
  locked,
  running,
  step,
  missingKey,
  lastAction,
  runDisabledReason,
  onUpdateMeta,
  onOpenSettings,
}: JevHeaderProps): ReactNode {
  const inputsDisabled = locked;
  const toggleRecognizer = (label: string): void => {
    const selected = meta.recognizers.includes(label);
    onUpdateMeta({
      recognizers: selected
        ? meta.recognizers.filter((item) => item !== label)
        : [...meta.recognizers, label],
    });
  };
  return (
    <div className="shrink-0 border-b border-line" data-testid="jev-header">
      <div className="flex flex-col">
        <div className="flex items-center gap-2 px-2 py-1">
          <span className="w-8 shrink-0 text-[10px] text-faint">目标</span>
          <input
            aria-label="目标"
            value={meta.goal}
            disabled={inputsDisabled}
            placeholder="这次要让 AI 做什么"
            onChange={(event) => onUpdateMeta({ goal: event.target.value })}
            className={cn(inputClass, 'min-w-0 flex-1')}
          />
          {running ? (
            <span className="shrink-0 text-badge text-dim">
              运行中{typeof step === 'number' ? ` · 第 ${step} 步` : ''}
            </span>
          ) : null}
          {!running && missingKey ? (
            <button
              type="button"
              onClick={onOpenSettings}
              className="h-5 shrink-0 rounded-sm px-1.5 text-badge text-brand hover:bg-raised"
            >
              去设置 → AI 自动
            </button>
          ) : null}
          {!running && runDisabledReason ? (
            <span className="shrink-0 text-[10px] text-faint" data-testid="jev-run-reason">
              {runDisabledReason}
            </span>
          ) : null}
        </div>
        {lastAction ? (
          <div className="flex items-center gap-2 border-t border-line/40 px-2 py-0.5 text-[10px] text-faint">
            <span className="w-8 shrink-0">上次</span>
            <span className="min-w-0 flex-1 truncate" title={lastAction}>
              {lastAction}
            </span>
          </div>
        ) : null}
        {recognizerLabels.length > 0 ? (
          <div
            className="flex items-start gap-2 border-t border-line/40 px-2 py-1"
            data-testid="jev-recognizers"
          >
            <span className="mt-0.5 w-8 shrink-0 text-[10px] text-faint">识别器</span>
            <div className="flex min-w-0 flex-1 flex-wrap gap-1">
              {recognizerLabels.map((label) => (
                <label
                  key={label}
                  className={cn(
                    'flex h-5 cursor-pointer items-center gap-1 rounded-sm border px-1 text-[10px]',
                    meta.recognizers.includes(label)
                      ? 'border-brand/60 bg-active text-fg'
                      : 'border-line text-dim hover:text-fg',
                  )}
                >
                  <input
                    type="checkbox"
                    aria-label={`识别器 ${label}`}
                    checked={meta.recognizers.includes(label)}
                    disabled={inputsDisabled}
                    onChange={() => toggleRecognizer(label)}
                    className="size-3 accent-[var(--brand,#4c8dff)]"
                  />
                  <span className="truncate">{label}</span>
                </label>
              ))}
            </div>
          </div>
        ) : null}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line/40 px-2 py-1">
          <span className="w-8 shrink-0 text-[10px] text-faint">参数</span>
          <NumberField
            label="间隔"
            ariaLabel="决策间隔"
            value={meta.intervalMs}
            min={0}
            disabled={inputsDisabled}
            onChange={(intervalMs) => onUpdateMeta({ intervalMs })}
          />
          <NumberField
            label="置信度"
            ariaLabel="置信度"
            value={meta.confidence}
            min={0}
            max={1}
            step={0.05}
            disabled={inputsDisabled}
            onChange={(confidence) => onUpdateMeta({ confidence })}
          />
          <NumberField
            label="最大步数"
            ariaLabel="最大步数"
            value={meta.maxSteps}
            min={1}
            disabled={inputsDisabled}
            onChange={(maxSteps) => onUpdateMeta({ maxSteps })}
          />
        </div>
      </div>
    </div>
  );
}
