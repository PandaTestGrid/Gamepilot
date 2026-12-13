/**
 * 单个策略节点卡片（React Flow nodeType = policyNode）。
 *
 * 参考行为树编辑器的样子：图标 + 名称 + 类型子行，自上而下连线；选中用橙色描边。
 * 参数默认收起（右侧「详情」里完整配置），点右上角箭头可以在节点内直接改。
 *
 * 运行态/耗时是画布单独注入的 data；卡片用 React.memo 只在自己真正变化时重渲染。
 */
import { Handle, type NodeProps, Position } from '@xyflow/react';
import { ChevronDown, ChevronsDownUp, ChevronsUpDown } from 'lucide-react';
import { memo, type ReactNode, useState } from 'react';

import { PolicyNodeFields } from '@/features/policy/PolicyNodeFields';
import { PolicyNodeIcon } from '@/features/policy/PolicyNodeIcon';
import { StatusDot } from '@/layout/shell/PanelShell';
import type { PolicyFlowNode } from '@/lib/policy/policy-layout';
import { POLICY_STATUS_LABELS } from '@/lib/policy/policy-meta';
import { policyNodeSummary } from '@/lib/policy/policy-summary';
import type { PolicyNodeRuntime, PolicyNodeStatus } from '@/lib/policy/types';
import { cn } from '@/lib/utils';
import type { DotTone } from '@/types';

const TONE: Readonly<Record<PolicyNodeStatus, DotTone>> = {
  idle: 'idle',
  running: 'pending',
  success: 'confirmed',
  failed: 'failed',
};

const IDLE_RUNTIME: PolicyNodeRuntime = { status: 'idle', ms: 0, totalMs: 0, error: null };

function runtimeText(runtime: PolicyNodeRuntime): string {
  if (runtime.totalMs > runtime.ms) {
    return `${runtime.ms}ms · 总 ${runtime.totalMs}ms`;
  }
  return `${runtime.ms}ms`;
}

function PolicyNodeCardComponent({ data, selected }: NodeProps<PolicyFlowNode>): ReactNode {
  const {
    node,
    typeLabel,
    status = 'idle',
    runtime = IDLE_RUNTIME,
    isRoot,
    hasChildren,
    collapsed,
    hiddenCount,
    recognizerLabels = [],
    locked = false,
    dropTarget = false,
  } = data;
  const title = data.title;
  const statusLabel = POLICY_STATUS_LABELS[status];
  const summary = policyNodeSummary(node);
  const hasFields =
    node.type === 'compare' ||
    node.type === 'skill' ||
    node.type === 'parallel' ||
    node.type === 'retry' ||
    node.type === 'timeout' ||
    node.type === 'cooldown' ||
    node.type === 'delay' ||
    node.type === 'until';
  const [expanded, setExpanded] = useState(false);

  return (
    <div
      data-testid={`policy-node-${node.id}`}
      data-policy-node-id={node.id}
      role="group"
      tabIndex={0}
      aria-label={`${typeLabel}：${title}${statusLabel && status !== 'idle' ? ` · ${statusLabel}` : ''}`}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          data.onSelect?.();
        }
      }}
      className={cn(
        'relative w-[184px] rounded-md border bg-panel px-2 py-1.5 text-left text-badge shadow-sm transition-colors focus-visible:outline focus-visible:outline-1 focus-visible:outline-brand',
        selected ? 'border-warn ring-1 ring-warn/40' : 'border-line hover:border-line-strong',
        dropTarget && 'border-brand ring-2 ring-brand/40',
        status === 'running' && 'flow-step-running',
        status === 'failed' && 'border-failed',
      )}
    >
      {!isRoot ? (
        <Handle
          type="target"
          position={Position.Top}
          className="!size-1.5 !border-0 !bg-dim"
        />
      ) : null}
      <div className="flex items-center gap-1.5">
        <PolicyNodeIcon
          type={node.type}
          className={cn('size-3.5 shrink-0', selected ? 'text-warn' : 'text-dim')}
        />
        <span className="min-w-0 flex-1 truncate font-medium text-fg">{title}</span>
        {isRoot ? (
          <span className="shrink-0 rounded-sm bg-brand/15 px-1 text-[10px] text-brand">根</span>
        ) : null}
        {hasChildren ? (
          <button
            type="button"
            data-testid={`policy-node-collapse-${node.id}`}
            title={collapsed ? '展开子树' : '折叠子树'}
            aria-label={`${collapsed ? '展开' : '折叠'} ${title} 的子树`}
            aria-expanded={!collapsed}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              if (!locked) {
                data.onToggleCollapse?.();
              }
            }}
            className={cn(
              'nodrag nopan flex size-4 shrink-0 items-center justify-center rounded-sm text-faint hover:bg-raised hover:text-fg',
              locked && 'cursor-not-allowed opacity-40',
            )}
          >
            {collapsed ? (
              <ChevronsUpDown className="size-3" strokeWidth={2} />
            ) : (
              <ChevronsDownUp className="size-3" strokeWidth={2} />
            )}
          </button>
        ) : null}
        {hasFields ? (
          <button
            type="button"
            title={expanded ? '收起节点参数' : '在节点内配置参数'}
            aria-label={`${expanded ? '收起' : '展开'} ${title} 的参数`}
            aria-expanded={expanded}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              if (!locked) {
                setExpanded((value) => !value);
              }
            }}
            className={cn(
              'nodrag nopan flex size-4 shrink-0 items-center justify-center rounded-sm text-faint hover:bg-raised hover:text-fg',
              locked && 'cursor-not-allowed opacity-40',
            )}
          >
            <ChevronDown className={cn('size-3 transition-transform', expanded && 'rotate-180')} strokeWidth={2} />
          </button>
        ) : null}
      </div>
      <div className="mt-0.5 flex items-center justify-between gap-2 text-[10px] text-faint">
        <span className="truncate">
          {isRoot ? `ROOT · ${typeLabel}` : typeLabel}
          {collapsed && hiddenCount > 0 ? (
            <span className="ml-1" title={`已折叠 ${hiddenCount} 个子节点`}>
              +{hiddenCount}
            </span>
          ) : null}
        </span>
        {status !== 'idle' ? (
          <span
            data-testid={`policy-node-runtime-${node.id}`}
            title={
              runtime.error
                ? `${statusLabel}：${runtime.error}`
                : `耗时 ${runtime.ms}ms${runtime.totalMs > runtime.ms ? ` · 含子树 ${runtime.totalMs}ms` : ''}`
            }
            className={cn(
              'flex shrink-0 items-center gap-1',
              status === 'failed' ? 'text-failed' : 'text-dim',
            )}
          >
            <StatusDot tone={TONE[status]} />
            {statusLabel}
            {runtime.ms > 0 ? <span className="font-mono text-[10px]">{runtimeText(runtime)}</span> : null}
          </span>
        ) : null}
      </div>
      {summary ? (
        <div
          data-testid={`policy-node-summary-${node.id}`}
          title={summary}
          className="mt-0.5 truncate text-[10px] text-dim"
        >
          {summary}
        </div>
      ) : null}
      {expanded && hasFields ? (
        <div
          className={cn(
            'nodrag nopan mt-1 border-t border-line pt-1',
            locked && 'pointer-events-none opacity-60',
          )}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
        >
          <PolicyNodeFields
            node={node}
            recognizerLabels={recognizerLabels}
            compact
            onChange={(params) => data.onChange?.(params)}
          />
        </div>
      ) : null}
      {hasChildren ? (
        <Handle
          type="source"
          position={Position.Bottom}
          className="!size-1.5 !border-0 !bg-dim"
        />
      ) : null}
    </div>
  );
}

export const PolicyNodeCard = memo(PolicyNodeCardComponent, (previous, next) => {
  const before = previous.data;
  const after = next.data;
  return (
    previous.selected === next.selected &&
    before.node === after.node &&
    before.title === after.title &&
    before.typeLabel === after.typeLabel &&
    before.isRoot === after.isRoot &&
    before.hasChildren === after.hasChildren &&
    before.collapsed === after.collapsed &&
    before.hiddenCount === after.hiddenCount &&
    before.status === after.status &&
    before.runtime === after.runtime &&
    before.locked === after.locked &&
    before.dropTarget === after.dropTarget &&
    before.recognizerLabels === after.recognizerLabels
  );
});
