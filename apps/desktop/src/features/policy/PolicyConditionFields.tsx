/**
 * 识别条件（compare）的表单：**直接选识别器图片**，不出现黑板键。
 *
 * 一张图 = 单图；多张图用 且 / 或 汇总（引擎 compare 的 items + mode）。
 * 识别器选择器支持「更换」，也支持在策略节点里直接「录制」新模板（回填 policyRecResult）。
 */
import { Plus, Trash2 } from 'lucide-react';
import { type ReactNode, useId } from 'react';

import { PolicyField } from '@/features/policy/PolicyField';
import { RecognizerPicker } from '@/components/recognizers/RecognizerPicker';
import {
  conditionItemsOf,
  conditionKeyForRecognizer,
  conditionModeOf,
  conditionParamsOf,
  recognizerLabelOfKey,
  type PolicyConditionItem,
  type PolicyConditionMode,
} from '@/lib/policy/policy-condition';
import { cn } from '@/lib/utils';

const MODES: ReadonlyArray<{ readonly id: PolicyConditionMode; readonly label: string }> = [
  { id: 'single', label: '单图' },
  { id: 'all', label: '且' },
  { id: 'any', label: '或' },
];

const EMPTY_ITEM: PolicyConditionItem = { key: '', op: 'exists' };

export function PolicyConditionFields({
  params,
  onChange,
  recognizerLabels,
  nodeId,
  compact = false,
}: {
  readonly params: Readonly<Record<string, unknown>>;
  readonly onChange: (params: Record<string, unknown>) => void;
  readonly recognizerLabels: readonly string[];
  readonly nodeId: string;
  readonly compact?: boolean;
}): ReactNode {
  const items = conditionItemsOf(params);
  const mode = conditionModeOf(params);
  const rows = items.length > 0 ? items : [EMPTY_ITEM];
  const modeFieldId = useId();

  const commit = (nextItems: readonly PolicyConditionItem[], nextMode: PolicyConditionMode): void => {
    onChange(conditionParamsOf(nextItems, nextMode));
  };

  const onMode = (nextMode: PolicyConditionMode): void => {
    if (nextMode === mode) {
      return;
    }
    if (nextMode === 'single') {
      commit([rows.find((item) => item.key) ?? rows[0] ?? EMPTY_ITEM], 'single');
      return;
    }
    const nextRows = rows.length >= 2 ? rows : [...rows, EMPTY_ITEM];
    commit(nextRows, nextMode);
  };

  const setItem = (index: number, label: string): void => {
    const next = [...rows];
    next[index] = { key: label.trim() ? conditionKeyForRecognizer(label) : '', op: 'exists' };
    commit(next, mode);
  };

  const removeItem = (index: number): void => {
    if (rows.length <= 1) {
      commit([EMPTY_ITEM], 'single');
      return;
    }
    const next = rows.filter((_, itemIndex) => itemIndex !== index);
    commit(next, next.length <= 1 ? 'single' : mode);
  };

  const addItem = (): void => {
    if (rows.length === 0) {
      commit([EMPTY_ITEM], mode === 'single' ? 'single' : mode);
      return;
    }
    commit([...rows, EMPTY_ITEM], mode === 'single' ? 'all' : mode);
  };

  return (
    <div className={cn('space-y-2', compact && 'space-y-1.5')} data-testid="policy-condition-fields">
      <PolicyField id={modeFieldId} label="判断">
        <div
          className="grid grid-cols-3 gap-0.5 rounded-sm border border-line bg-canvas p-0.5"
          data-testid="policy-condition-mode"
        >
          {MODES.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={mode === item.id}
              data-testid={`policy-condition-mode-${item.id}`}
              onClick={() => onMode(item.id)}
              className={cn(
                'rounded-sm py-0.5 text-center transition-colors',
                compact ? 'text-[10px]' : 'text-badge',
                mode === item.id
                  ? 'bg-brand/20 font-medium text-brand ring-1 ring-inset ring-brand/50'
                  : 'text-dim hover:bg-raised hover:text-fg',
              )}
            >
              {item.label}
            </button>
          ))}
        </div>
      </PolicyField>

      <div className={cn('space-y-2', compact && 'space-y-1.5')}>
        {rows.map((item, index) => (
          <div key={`condition-${index}`} className="space-y-0.5" data-testid={`policy-condition-item-${index}`}>
            <div className="flex items-center justify-between">
              <span className="text-[10px] text-faint">
                {mode === 'single' ? '识别器' : `图 ${index + 1}`}
              </span>
              {rows.length > 1 ? (
                <button
                  type="button"
                  aria-label={`删除图片条件 ${index + 1}`}
                  data-testid={`policy-condition-remove-${index}`}
                  onClick={() => removeItem(index)}
                  className="inline-flex items-center rounded-sm p-0.5 text-faint hover:bg-raised hover:text-failed"
                >
                  <Trash2 className="size-3" strokeWidth={2} />
                </button>
              ) : null}
            </div>
            <RecognizerPicker
              value={recognizerLabelOfKey(item.key)}
              labels={recognizerLabels}
              policyNodeId={nodeId}
              policyRecSlot={index}
              compact={compact}
              previewMaxHeight={compact ? 44 : undefined}
              showThreshold={!compact && mode === 'single'}
              onChange={(label) => setItem(index, label)}
            />
          </div>
        ))}
      </div>

      <button
        type="button"
        data-testid="policy-condition-add"
        onClick={addItem}
        className={cn(
          'flex w-full items-center justify-center gap-1 rounded-sm border border-dashed border-line text-dim hover:border-brand/50 hover:text-brand',
          compact ? 'py-0.5 text-[10px]' : 'py-1 text-badge',
        )}
      >
        <Plus className="size-3" strokeWidth={2} />
        {compact ? '加图' : '添加一张图像条件'}
      </button>
    </div>
  );
}
