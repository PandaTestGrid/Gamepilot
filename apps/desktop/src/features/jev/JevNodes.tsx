/**
 * Jev 积木节点卡（React Flow nodeTypes）。
 *
 * 和流程模块卡同一套扁平样式：图标 + 类型徽标 + 名称 + 摘要，选中用 brand 描边；
 * 依赖问题答案却没接线的输入在卡上直接标「未接问题」；悬停出现删除按钮。
 * 端口约定：
 * - 问题卡右侧 `answer` 输出；
 * - 动作卡左侧 `target`（点击目标）或 `direction`（滑动方向）输入；
 * - 停止卡左侧 `stop` 输入，只接「是/否」问题。
 */
import { Handle, type Node, type NodeProps, Position } from '@xyflow/react';
import { Ban, ListChecks, MousePointerClick, MoveRight, Octagon, Timer, Trash2 } from 'lucide-react';
import { type ReactNode } from 'react';

import {
  jevActionSummary,
  jevBlockSubtitle,
  jevBlockTitle,
  jevQuestionSummary,
  jevStopSummary,
  JEV_QUESTION_MODE_LABELS,
} from '@/features/jev/jev-labels';
import type { JevBlock } from '@/lib/jev/jev-compile';
import { cn } from '@/lib/utils';

export interface JevFlowNodeData extends Record<string, unknown> {
  readonly block: JevBlock;
  readonly locked: boolean;
  /** 依赖问题答案的输入没接线：卡上标出来（与右栏提示一致） */
  readonly missingAnswer?: boolean;
  /** 运行中：最近一次执行到的积木 */
  readonly active?: boolean;
  /** 卡片上直接改字段（说明等） */
  readonly onPatch?: (patch: Record<string, unknown>) => void;
  /** 本轮运行里模型对这块的回答 */
  readonly answer?: { readonly value: string; readonly confidence: number } | null;
  /** 键盘选中（Enter/Space）；鼠标点击由 React Flow 的 onNodeClick 处理 */
  readonly onSelect?: () => void;
  /** 卡上悬停删除（和流程模块卡一致） */
  readonly onRemove?: () => void;
}

export type JevQuestionNodeType = Node<JevFlowNodeData, 'jevQuestion'>;
export type JevActionNodeType = Node<JevFlowNodeData, 'jevAction'>;
export type JevStopNodeType = Node<JevFlowNodeData, 'jevStop'>;
export type JevFlowNode = JevQuestionNodeType | JevActionNodeType | JevStopNodeType;

const HANDLE =
  '!size-2.5 !rounded-full !border !border-dim !bg-canvas hover:!border-brand hover:!bg-brand';

function cardClass(selected: boolean, locked: boolean, active = false): string {
  return cn(
    'w-[222px] rounded-sm border bg-panel px-2.5 py-2 text-left text-badge shadow-sm transition-shadow',
    active
      ? 'border-brand shadow-[0_0_0_2px_var(--brand,#4c8dff)]'
      : selected
        ? 'border-brand ring-1 ring-brand/40'
        : 'border-line hover:border-line-strong',
    locked ? 'opacity-80' : '',
  );
}

function iconOf(block: JevBlock): ReactNode {
  if (block.kind === 'question') {
    return block.mode === 'choice' ? <ListChecks className="size-3.5" /> : <Ban className="size-3.5" />;
  }
  if (block.kind === 'action') {
    if (block.actionKind === 'tap') {
      return <MousePointerClick className="size-3.5" />;
    }
    if (block.actionKind === 'swipe') {
      return <MoveRight className="size-3.5" />;
    }
    return <Timer className="size-3.5" />;
  }
  return <Octagon className="size-3.5" />;
}

function kindLabelOf(block: JevBlock): string {
  if (block.kind === 'question') {
    return JEV_QUESTION_MODE_LABELS[block.mode];
  }
  if (block.kind === 'action') {
    return jevBlockSubtitle(block);
  }
  return '停止条件';
}

function JevBlockCard({
  block,
  selected,
  locked,
  summary,
  missingAnswer,
  active,
  onSelect,
  onRemove,
  onPatch,
  answer,
  children,
}: {
  block: JevBlock;
  selected: boolean;
  locked: boolean;
  summary: string;
  missingAnswer?: boolean;
  active?: boolean;
  onSelect?: () => void;
  onPatch?: (patch: Record<string, unknown>) => void;
  answer?: { readonly value: string; readonly confidence: number } | null;
  onRemove?: () => void;
  children: ReactNode;
}): ReactNode {
  return (
    <div
      data-testid={`jev-node-${block.id}`}
      data-jev-block-id={block.id}
      role="group"
      tabIndex={0}
      aria-label={`${jevBlockSubtitle(block)}：${jevBlockTitle(block)}`}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onSelect?.();
        }
      }}
      onClick={() => onSelect?.()}
      className={cardClass(selected, locked, active)}
    >
      <div className="flex items-start gap-1.5">
        <span className="mt-0.5 shrink-0 text-dim">{children}</span>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-1">
            <span className="rounded-sm bg-raised px-1 text-[10px] leading-4 text-dim">
              {kindLabelOf(block)}
            </span>
            {missingAnswer ? (
              <span
                title="这个输入需要连一条「问题答案」过来的线；没接的话运行前会被拦下"
                className="rounded-sm border border-line px-1 text-[10px] leading-4 text-faint"
              >
                未接问题
              </span>
            ) : null}
          </div>
          <p className="mt-1 truncate text-ui font-medium leading-snug text-fg">{jevBlockTitle(block)}</p>
          <p className="mt-0.5 truncate text-[10px] leading-snug text-dim" title={summary}>
            {summary || jevBlockSubtitle(block)}
          </p>
          {answer ? (
            <div
              data-testid="jev-node-answer"
              className="mt-1 flex items-center gap-1 rounded-sm border border-brand/40 bg-brand/10 px-1 py-0.5 text-[10px] leading-4 text-fg"
              title={`模型答案：${answer.value}（置信度 ${answer.confidence.toFixed(2)}）`}
            >
              <span className="shrink-0 text-brand">答案</span>
              <span className="min-w-0 flex-1 truncate">{answer.value}</span>
              <span className="shrink-0 text-faint">{answer.confidence.toFixed(2)}</span>
            </div>
          ) : null}
          {onPatch ? (
            <input
              aria-label="说明"
              value={block.description ?? ''}
              placeholder="说明（可选）"
              onChange={(event) => onPatch({ description: event.target.value })}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => event.stopPropagation()}
              className="nodrag nopan mt-1 h-5 w-full rounded-sm border border-line bg-canvas px-1 text-[10px] text-fg placeholder:text-faint focus:border-brand focus:outline-none"
            />
          ) : null}
        </div>
        {onRemove ? (
          <button
            type="button"
            aria-label={`删除积木 ${jevBlockTitle(block)}`}
            title="删除积木"
            onClick={(event) => {
              event.stopPropagation();
              onRemove();
            }}
            className="nodrag nopan hidden size-5 shrink-0 items-center justify-center rounded-sm text-dim hover:bg-raised hover:text-failed group-hover:flex"
          >
            <Trash2 className="size-3" />
          </button>
        ) : null}
      </div>
    </div>
  );
}

export function JevQuestionNode({ data, selected }: NodeProps<JevQuestionNodeType>): ReactNode {
  const block = data.block;
  if (block.kind !== 'question') {
    return null;
  }
  const summary =
    block.mode === 'choice'
      ? block.optionsKind === 'elements'
        ? '画面元素'
        : jevQuestionSummary(block)
      : '是 / 否';
  return (
    <div className="group relative">
      <JevBlockCard
        block={block}
        selected={selected}
        locked={data.locked}
        summary={summary}
        onSelect={data.onSelect}
        onRemove={data.onRemove}
        onPatch={data.onPatch}
        answer={data.answer}
      >
        {iconOf(block)}
      </JevBlockCard>
      <Handle type="source" position={Position.Right} id="answer" className={HANDLE} title="答案输出" />
    </div>
  );
}

export function JevActionNode({ data, selected }: NodeProps<JevActionNodeType>): ReactNode {
  const block = data.block;
  if (block.kind !== 'action') {
    return null;
  }
  return (
    <div className="group relative">
      {block.actionKind === 'tap' ? (
        <Handle type="target" position={Position.Left} id="target" className={HANDLE} title="点击目标输入" />
      ) : null}
      {block.actionKind === 'swipe' ? (
        <>
          <Handle
            type="target"
            position={Position.Left}
            id="from"
            style={{ top: '28%' }}
            className={HANDLE}
            title="滑动起点输入（问题答案）"
          />
          <Handle
            type="target"
            position={Position.Left}
            id="to"
            style={{ top: '52%' }}
            className={HANDLE}
            title="滑动终点输入（问题答案）"
          />
          <Handle
            type="target"
            position={Position.Left}
            id="direction"
            style={{ top: '76%' }}
            className={HANDLE}
            title="滑动方向输入"
          />
        </>
      ) : null}
      <JevBlockCard
        block={block}
        selected={selected}
        locked={data.locked}
        summary={jevActionSummary(block)}
        missingAnswer={data.missingAnswer}
        active={data.active}
        onSelect={data.onSelect}
        onRemove={data.onRemove}
        onPatch={data.onPatch}
        answer={data.answer}
      >
        {iconOf(block)}
      </JevBlockCard>
    </div>
  );
}

export function JevStopNode({ data, selected }: NodeProps<JevStopNodeType>): ReactNode {
  const block = data.block;
  if (block.kind !== 'stop') {
    return null;
  }
  return (
    <div className="group relative">
      <Handle type="target" position={Position.Left} id="stop" className={HANDLE} title="是/否问题输入" />
      <JevBlockCard
        block={block}
        selected={selected}
        locked={data.locked}
        summary={jevStopSummary(block)}
        onSelect={data.onSelect}
        onRemove={data.onRemove}
        onPatch={data.onPatch}
        answer={data.answer}
      >
        {iconOf(block)}
      </JevBlockCard>
    </div>
  );
}
