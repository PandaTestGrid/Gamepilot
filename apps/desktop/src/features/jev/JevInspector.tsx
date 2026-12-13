/** Jev 右栏「详情」：按选中积木的类型显示可改字段；运行中整体只读。 */
import { X } from 'lucide-react';
import { type ReactNode } from 'react';

import {
  JEV_ACTION_KIND_LABELS,
  JEV_DIRECTION_KIND_LABELS,
  JEV_FROM_KIND_LABELS,
  JEV_QUESTION_MODE_LABELS,
  JEV_SWIPE_DIRECTION_LABELS,
  JEV_TARGET_KIND_LABELS,
  JEV_TO_KIND_LABELS,
  jevBlockSubtitle,
  jevBlockTitle,
} from '@/features/jev/jev-labels';
import type { JevBlock, JevFromKind, JevToKind } from '@/lib/jev/jev-compile';
import type { JevSwipeDirection } from '@/lib/jev/types';
import type {
  JevActionPatch,
  JevQuestionPatch,
  JevStopPatch,
} from '@/features/jev/use-jev-editor';

const inputClass =
  'h-7 w-full rounded-sm border border-line bg-canvas px-1.5 text-badge text-fg focus:border-brand focus:outline-none';
const selectClass = inputClass;

function GroupTitle({ children }: { children: ReactNode }): ReactNode {
  return <div className="pt-1 text-[10px] font-medium text-dim">{children}</div>;
}

function Field({ label, children }: { label: string; children: ReactNode }): ReactNode {
  return (
    <label className="block space-y-0.5">
      <span className="block text-[10px] text-faint">{label}</span>
      {children}
    </label>
  );
}

function numberValue(event: { target: { value: string } }, fallback: number): number {
  const parsed = Number(event.target.value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function AnswerHint({ connected }: { connected: boolean }): ReactNode {
  return (
    <span className={`text-[10px] ${connected ? 'text-dim' : 'text-warn'}`}>
      {connected ? '已连接问题答案' : '未连接问题'}
    </span>
  );
}

function QuestionFields({
  block,
  onChange,
}: {
  block: Extract<JevBlock, { kind: 'question' }>;
  onChange: (patch: JevQuestionPatch) => void;
}): ReactNode {
  const updateOption = (index: number, patch: Partial<{ value: string; label: string }>): void => {
    onChange({
      options: block.options.map((option, itemIndex) =>
        itemIndex === index ? { ...option, ...patch } : option,
      ),
    });
  };
  return (
    <>
      <GroupTitle>问题</GroupTitle>
      <Field label="问题类型">
        <select
          aria-label="问题类型"
          value={block.mode}
          onChange={(event) => onChange({ mode: event.target.value as 'choice' | 'noul' })}
          className={selectClass}
        >
          <option value="choice">{JEV_QUESTION_MODE_LABELS.choice}</option>
          <option value="noul">{JEV_QUESTION_MODE_LABELS.noul}</option>
        </select>
      </Field>
      <Field label="问法">
        <input
          aria-label="问法"
          value={block.instructions}
          placeholder="例如：下一步点哪里？"
          onChange={(event) => onChange({ instructions: event.target.value })}
          className={inputClass}
        />
      </Field>
      {block.mode === 'choice' ? (
        <>
          <GroupTitle>选项</GroupTitle>
          <Field label="选项来源">
            <select
              aria-label="选项来源"
              value={block.optionsKind}
              onChange={(event) => onChange({ optionsKind: event.target.value as 'fixed' | 'elements' })}
              className={selectClass}
            >
              <option value="fixed">固定选项</option>
              <option value="elements">画面元素</option>
            </select>
          </Field>
          {block.optionsKind === 'fixed' ? (
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[10px] text-faint">
                <span>选项</span>
                <button
                  type="button"
                  aria-label="添加选项"
                  onClick={() =>
                    onChange({
                      options: [
                        ...block.options,
                        { value: `option-${block.options.length + 1}`, label: `选项 ${block.options.length + 1}` },
                      ],
                    })
                  }
                  className="rounded-sm px-1 text-dim hover:bg-raised hover:text-fg"
                >
                  添加选项
                </button>
              </div>
              {block.options.map((option, index) => (
                <div key={`${option.value}-${index}`} className="flex items-center gap-1">
                  <input
                    aria-label={`选项值 ${index + 1}`}
                    value={option.value}
                    onChange={(event) => updateOption(index, { value: event.target.value })}
                    className={inputClass}
                  />
                  <input
                    aria-label={`选项文本 ${index + 1}`}
                    value={option.label}
                    onChange={(event) => updateOption(index, { label: event.target.value })}
                    className={inputClass}
                  />
                  <button
                    type="button"
                    aria-label={`删除选项 ${index + 1}`}
                    onClick={() => onChange({ options: block.options.filter((_item, itemIndex) => itemIndex !== index) })}
                    className="shrink-0 rounded-sm px-1 text-dim hover:bg-raised hover:text-fg"
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          ) : null}
        </>
      ) : null}
    </>
  );
}

function ActionFields({
  block,
  connected,
  onChange,
}: {
  block: Extract<JevBlock, { kind: 'action' }>;
  connected: { readonly target: boolean; readonly direction: boolean; readonly from: boolean; readonly to: boolean };
  onChange: (patch: JevActionPatch) => void;
}): ReactNode {
  return (
    <>
      <GroupTitle>动作</GroupTitle>
      <Field label="动作类型">
        <select
          aria-label="动作类型"
          value={block.actionKind}
          onChange={(event) => onChange({ actionKind: event.target.value as 'tap' | 'swipe' | 'wait' })}
          className={selectClass}
        >
          {Object.entries(JEV_ACTION_KIND_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </Field>
      <Field label="名称">
        <input
          aria-label="动作名称"
          value={block.label}
          onChange={(event) => onChange({ label: event.target.value })}
          className={inputClass}
        />
      </Field>
      {block.actionKind === 'wait' ? (
        <Field label="等待（毫秒）">
          <input
            aria-label="等待毫秒"
            type="number"
            min={1}
            value={block.ms}
            onChange={(event) => onChange({ ms: numberValue(event, block.ms) })}
            className={inputClass}
          />
        </Field>
      ) : null}
      {block.actionKind === 'tap' ? (
        <>
          <GroupTitle>目标</GroupTitle>
          <Field label="目标来源">
            <select
              aria-label="目标来源"
              value={block.targetKind}
              onChange={(event) => onChange({ targetKind: event.target.value as 'fixed-label' | 'fixed-point' | 'answer' })}
              className={selectClass}
            >
              {Object.entries(JEV_TARGET_KIND_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
          {block.targetKind === 'fixed-label' ? (
            <Field label="识别器名称">
              <input
                aria-label="识别器名称"
                value={block.targetLabel}
                onChange={(event) => onChange({ targetLabel: event.target.value })}
                className={inputClass}
              />
            </Field>
          ) : null}
          {block.targetKind === 'fixed-point' ? (
            <div className="flex gap-1">
              <Field label="X">
                <input
                  aria-label="坐标 X"
                  type="number"
                  min={0}
                  max={1}
                  step={0.01}
                  value={block.x}
                  onChange={(event) => onChange({ x: numberValue(event, block.x) })}
                  className={inputClass}
                />
              </Field>
              <Field label="Y">
                <input
                  aria-label="坐标 Y"
                  type="number"
                  min={0}
                  max={1}
                  step={0.01}
                  value={block.y}
                  onChange={(event) => onChange({ y: numberValue(event, block.y) })}
                  className={inputClass}
                />
              </Field>
            </div>
          ) : null}
          {block.targetKind === 'answer' ? <AnswerHint connected={connected.target} /> : null}
        </>
      ) : null}
      {block.actionKind === 'swipe' ? (
        <>
          <GroupTitle>滑动</GroupTitle>
          <Field label="起点来源">
            <select
              aria-label="滑动起点来源"
              value={block.fromKind}
              onChange={(event) => onChange({ fromKind: event.target.value as JevFromKind })}
              className={selectClass}
            >
              {Object.entries(JEV_FROM_KIND_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
          {block.fromKind === 'fixed-point' ? (
            <div className="flex gap-1">
              <Field label="起点 X">
                <input
                  aria-label="起点 X"
                  type="number"
                  min={0}
                  max={1}
                  step={0.01}
                  value={block.fromX}
                  onChange={(event) => onChange({ fromX: numberValue(event, block.fromX) })}
                  className={inputClass}
                />
              </Field>
              <Field label="起点 Y">
                <input
                  aria-label="起点 Y"
                  type="number"
                  min={0}
                  max={1}
                  step={0.01}
                  value={block.fromY}
                  onChange={(event) => onChange({ fromY: numberValue(event, block.fromY) })}
                  className={inputClass}
                />
              </Field>
            </div>
          ) : null}
          {block.fromKind === 'answer' ? <AnswerHint connected={connected.from} /> : null}
          <Field label="终点来源">
            <select
              aria-label="滑动终点来源"
              value={block.toKind}
              onChange={(event) => onChange({ toKind: event.target.value as JevToKind })}
              className={selectClass}
            >
              {Object.entries(JEV_TO_KIND_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
          {block.toKind === 'fixed-point' ? (
            <div className="flex gap-1">
              <Field label="终点 X">
                <input
                  aria-label="终点 X"
                  type="number"
                  min={0}
                  max={1}
                  step={0.01}
                  value={block.toX}
                  onChange={(event) => onChange({ toX: numberValue(event, block.toX) })}
                  className={inputClass}
                />
              </Field>
              <Field label="终点 Y">
                <input
                  aria-label="终点 Y"
                  type="number"
                  min={0}
                  max={1}
                  step={0.01}
                  value={block.toY}
                  onChange={(event) => onChange({ toY: numberValue(event, block.toY) })}
                  className={inputClass}
                />
              </Field>
            </div>
          ) : null}
          {block.toKind === 'answer' ? <AnswerHint connected={connected.to} /> : null}
          <Field label="方向来源">
            <select
              aria-label="方向来源"
              value={block.directionKind}
              onChange={(event) => onChange({ directionKind: event.target.value as 'fixed' | 'answer' })}
              className={selectClass}
            >
              {Object.entries(JEV_DIRECTION_KIND_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
          {block.directionKind === 'fixed' ? (
            <Field label="方向">
              <select
                aria-label="方向"
                value={block.direction}
                onChange={(event) => onChange({ direction: event.target.value as JevSwipeDirection })}
                className={selectClass}
              >
                {Object.entries(JEV_SWIPE_DIRECTION_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
          ) : (
            <AnswerHint connected={connected.direction} />
          )}
        </>
      ) : null}
    </>
  );
}

function StopFields({
  block,
  onChange,
}: {
  block: Extract<JevBlock, { kind: 'stop' }>;
  onChange: (patch: JevStopPatch) => void;
}): ReactNode {
  return (
    <>
      <GroupTitle>停止条件</GroupTitle>
      <Field label="停止阈值">
      <input
        aria-label="停止阈值"
        type="number"
        min={0}
        max={1}
        step={0.01}
        value={block.threshold}
        onChange={(event) => onChange({ threshold: numberValue(event, block.threshold) })}
        className={inputClass}
      />
      </Field>
    </>
  );
}

export function JevInspector({
  block,
  locked,
  answerConnected,
  onChangeQuestion,
  onChangeAction,
  onChangeStop,
  onRemove,
  onClose,
}: {
  block: JevBlock | null;
  locked: boolean;
  /** 当前积木各输入端口是否已经接上问题（answer 类型时显示状态） */
  answerConnected: { readonly target: boolean; readonly direction: boolean; readonly from: boolean; readonly to: boolean };
  onChangeQuestion: (patch: JevQuestionPatch) => void;
  onChangeAction: (patch: JevActionPatch) => void;
  onChangeStop: (patch: JevStopPatch) => void;
  onRemove: () => void;
  /** 关闭详情 = 取消选中（画布点空白同样会收起） */
  onClose: () => void;
}): ReactNode {
  if (!block) {
    return null;
  }
  return (
    <div data-testid="jev-inspector" className="flex h-full min-h-0 flex-col">
      <div className="flex h-[26px] shrink-0 items-center gap-1.5 border-b border-line px-2">
        <span className="shrink-0 text-badge text-dim">详情</span>
        <span className="shrink-0 rounded-sm border border-line px-1 text-[10px] leading-4 text-dim">
          {jevBlockSubtitle(block)}
        </span>
        <span
          className="min-w-0 flex-1 truncate text-right text-[10px] text-faint"
          title={jevBlockTitle(block)}
        >
          {jevBlockTitle(block)}
        </span>
        <button
          type="button"
          aria-label="关闭详情"
          title="关闭详情（Esc / 画布空白也可以）"
          onClick={onClose}
          className="flex size-5 shrink-0 items-center justify-center rounded-sm text-dim hover:bg-raised hover:text-fg"
        >
          <X className="size-3" />
        </button>
      </div>
      <fieldset
        disabled={locked}
        className="m-0 flex min-h-0 flex-1 flex-col gap-2 overflow-auto border-0 p-2 disabled:opacity-60"
      >
        {block.kind === 'question' ? (
          <QuestionFields block={block} onChange={onChangeQuestion} />
        ) : block.kind === 'action' ? (
          <ActionFields block={block} connected={answerConnected} onChange={onChangeAction} />
        ) : (
          <StopFields block={block} onChange={onChangeStop} />
        )}
        <div className="flex-1" />
        <button
          type="button"
          onClick={onRemove}
          className="h-6 shrink-0 rounded-sm border border-line px-2 text-badge text-dim hover:border-failed hover:text-failed"
        >
          删除积木
        </button>
      </fieldset>
    </div>
  );
}
