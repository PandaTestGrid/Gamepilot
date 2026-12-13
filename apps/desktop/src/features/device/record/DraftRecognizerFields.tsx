/**
 * 识别器草稿表单的共享字段：图像模板（RecordOverlay）与文字识别（OcrRecognizerDialog）共用。
 *
 * 只收两边**逐字相同**的控件（点选范围、阈值、注册为/归属节点、底部保存取消）；
 * 各自的专属区（Record 的 OCR 按钮/进度、Ocr 的「要识别的文字」）留在自己的对话框里。
 * 所有 `data-testid` 与文案必须保持原样 —— 两个对话框的测试是这里的回归网。
 */
import { type ReactNode } from 'react';

import { Check, Field, Radio } from '@/features/device/record/DraftOverlayShell';
import { PICK_SIZE_PRESETS } from '@/features/device/record/draft-recognizer';
import { cn } from '@/lib/utils';
import { useUiStore } from '@/stores/ui.store';
import type { GraphData, RecordDraft } from '@/types';

/** 点选范围：滑块 + 预设边长按钮（单选高亮）。 */
export function PickSizeField({
  px,
  onChange,
}: {
  px: number;
  onChange: (px: number) => void;
}): ReactNode {
  return (
    <Field
      label={
        <div className="flex items-center justify-between">
          <span>点选范围 {px}px</span>
          <div className="flex items-center gap-0.5">
            {PICK_SIZE_PRESETS.map((preset) => {
              const active = Math.abs(px - preset.value) < 1;
              return (
                <button
                  key={preset.label}
                  type="button"
                  title={`${preset.value}×${preset.value} px`}
                  data-testid={`pick-size-${preset.value}`}
                  onClick={() => onChange(preset.value)}
                  className={cn(
                    'rounded-sm px-1 py-0.5 text-[10px] leading-none',
                    active ? 'bg-brand/20 font-medium text-brand' : 'text-dim hover:bg-raised hover:text-fg',
                  )}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
        </div>
      }
    >
      <input
        type="range"
        aria-label="点选范围"
        min={32}
        max={320}
        step={8}
        value={px}
        onChange={(event) => onChange(Number(event.target.value))}
        className="h-1 w-full accent-[var(--brand)]"
      />
      <p className="mt-1 text-[10px] leading-snug text-faint">
        方形 {px}×{px} px；要自由宽高用「框选」
      </p>
    </Field>
  );
}

/** 匹配/置信度阈值：滑块 + 「当前分数」对照（文案与提示按识别器种类由调用方给）。 */
export function ThresholdField({
  draft,
  label,
  hint,
}: {
  draft: RecordDraft;
  label: string;
  hint?: string;
}): ReactNode {
  const updateDraft = useUiStore((state) => state.updateDraft);
  return (
    <Field
      label={
        <div className="flex items-center justify-between">
          <span>
            {label} {draft.threshold.toFixed(2)}
          </span>
          <span
            className={cn(
              'font-mono text-badge',
              draft.score >= draft.threshold ? 'text-confirmed' : 'text-pending',
            )}
          >
            当前 {draft.score.toFixed(2)}
          </span>
        </div>
      }
    >
      <input
        type="range"
        min={0.5}
        max={1}
        step={0.01}
        value={draft.threshold}
        onChange={(event) => updateDraft({ threshold: Number(event.target.value) })}
        className="h-1 w-full accent-[var(--brand)]"
      />
      {hint ? <p className="mt-1 text-[10px] leading-snug text-faint">{hint}</p> : null}
    </Field>
  );
}

/** 老状态图才会挂的「注册为 / 归属节点」；步骤链工作流（flowMode）不显示。 */
export function RegisterFields({
  graph,
  draft,
  flowMode,
}: {
  graph: GraphData | undefined;
  draft: RecordDraft;
  flowMode: boolean;
}): ReactNode {
  const updateDraft = useUiStore((state) => state.updateDraft);
  if (flowMode) {
    return null;
  }
  return (
    <>
      <Field label="注册为">
        <div className="flex gap-2">
          <Check
            checked={draft.asEnter}
            onChange={(checked) => updateDraft({ asEnter: checked })}
            label="状态判定 enter"
          />
          <Check
            checked={draft.asActionTarget}
            onChange={(checked) => updateDraft({ asActionTarget: checked })}
            label="动作目标"
          />
        </div>
      </Field>

      <Field label="归属节点">
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-2">
            <Radio
              checked={draft.targetMode === 'new'}
              onChange={() => updateDraft({ targetMode: 'new' })}
              label="新建节点"
            />
            <input
              value={draft.newNodeName}
              onChange={(event) => updateDraft({ newNodeName: event.target.value })}
              disabled={draft.targetMode !== 'new'}
              className="h-6 min-w-0 flex-1 rounded-sm border border-line bg-canvas px-1.5 text-body disabled:opacity-40 focus:border-brand focus:outline-none"
            />
          </div>
          <div className="flex items-center gap-2">
            <Radio
              checked={draft.targetMode === 'existing'}
              onChange={() =>
                updateDraft({ targetMode: 'existing', targetNodeId: graph?.activeNodeId ?? null })
              }
              label="现有节点"
            />
            <select
              value={draft.targetNodeId ?? ''}
              onChange={(event) => updateDraft({ targetNodeId: event.target.value })}
              disabled={draft.targetMode !== 'existing'}
              className="h-6 min-w-0 flex-1 rounded-sm border border-line bg-canvas px-1 text-body disabled:opacity-40 focus:border-brand focus:outline-none"
            >
              <option value="">（选择）</option>
              {(graph?.nodes ?? []).map((node) => (
                <option key={node.id} value={node.id}>
                  {node.name} ({node.id})
                </option>
              ))}
            </select>
          </div>
        </div>
      </Field>
    </>
  );
}

/** 底部「保存 / 取消」；OCR 表单没填字时禁用保存（Record 表单始终可点）。 */
export function DraftDialogActions({
  canSave = true,
  saveTitle,
  onSave,
  onCancel,
}: {
  canSave?: boolean;
  saveTitle?: string;
  onSave: () => void;
  onCancel: () => void;
}): ReactNode {
  return (
    <div className="mt-2.5 flex items-center gap-1.5">
      <button
        type="button"
        onClick={onSave}
        disabled={!canSave}
        title={canSave ? undefined : saveTitle}
        className="h-6 flex-1 rounded-sm bg-brand text-body font-medium text-[#0b0d12] hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
      >
        保存
      </button>
      <button
        type="button"
        onClick={onCancel}
        className="h-6 rounded-sm border border-line px-2.5 text-body text-dim hover:bg-raised hover:text-fg"
      >
        取消
      </button>
    </div>
  );
}
