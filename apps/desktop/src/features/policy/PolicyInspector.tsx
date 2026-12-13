/**
 * 右栏节点详情：参考行为树编辑器的 Details 面板。
 *
 * 顶部固定标题，下面按「描述 / 校验 / 参数 / 运行 / 结构」分组：名称与类型、该类型
 * 真正认识的参数、当前节点的问题、运行状态与耗时、父节点切换/删除。
 * 结构操作全部是可选 props，判断与改写树由纯函数负责。
 */
import { RotateCcw, SlidersHorizontal } from 'lucide-react';
import { type ReactNode, useId } from 'react';

import { POLICY_INPUT_CLS } from '@/features/policy/PolicyField';
import { PolicyNodeFields } from '@/features/policy/PolicyNodeFields';
import { PolicyTickSetting } from '@/features/policy/PolicyTickSetting';
import { GhostButton } from '@/layout/shell/PanelShell';
import { POLICY_PRIORITY_MAX, POLICY_PRIORITY_MIN, type PolicyNodePatch, type PolicyParentOption } from '@/lib/policy/policy-model';
import {
  POLICY_NODE_GROUPS,
  POLICY_STATUS_LABELS,
  policyNodeDisplayLabel,
  policyTypeMeta,
} from '@/lib/policy/policy-meta';
import type { PolicyNode, PolicyNodeRuntime, PolicyNodeStatus } from '@/lib/policy/types';
import { cn } from '@/lib/utils';

/** 父节点下拉选项：缩进最多 4 层、名字超长截断（256px 右栏里不让下拉被长名字撑宽） */
function parentOptionLabel(option: PolicyParentOption): string {
  const indent = '\u00a0\u00a0'.repeat(Math.min(option.depth, 4));
  const label = option.label.length > 16 ? `${option.label.slice(0, 16)}…` : option.label;
  return `${indent}${label}`;
}

function Section({
  title,
  children,
  action,
}: {
  readonly title: string;
  readonly children: ReactNode;
  readonly action?: ReactNode;
}): ReactNode {
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <div className="text-[10px] font-medium text-faint">{title}</div>
        {action}
      </div>
      {children}
    </div>
  );
}

export interface PolicyInspectorProps {
  readonly node: PolicyNode | null;
  readonly status: PolicyNodeStatus;
  readonly runtime?: PolicyNodeRuntime;
  /** 当前节点自身的校验问题（结构 + 参数） */
  readonly issues?: readonly string[];
  readonly onChange: (patch: PolicyNodePatch) => void;
  readonly onRemove: () => void;
  /** 不能删的原因（根节点）：按钮置灰并给出悬停提示 */
  readonly removeBlockedReason?: string;
  /** 识别器候选（节点参数里的图片从这里选；不传就没有可选图片） */
  readonly recognizerLabels?: readonly string[];
  /** 把参数恢复成该类型默认值；不传则不渲染按钮 */
  readonly onResetParams?: () => void;
  /** 可换的父节点（`listPolicyParentOptions` 的结果，含 current）；不传则不渲染下拉 */
  readonly parentOptions?: readonly PolicyParentOption[];
  readonly onReparent?: (parentId: string) => void;
  /** 根节点详情里的 Tick 间隔设置用（当前工作流目录） */
  readonly workflowRoot?: string;
}

export function PolicyInspector({
  node,
  status,
  runtime,
  issues = [],
  onChange,
  onRemove,
  removeBlockedReason,
  recognizerLabels = [],
  onResetParams,
  parentOptions,
  onReparent,
  workflowRoot,
}: PolicyInspectorProps): ReactNode {
  const labelId = useId();
  const typeId = useId();
  const priorityId = useId();
  const parentId = useId();
  /** 文档入口（Root）固定：不能换类型、无优先级/参数 */
  const isRoot = node?.type === 'root';

  const hasParams =
    node !== null &&
    (node.type === 'compare' ||
      node.type === 'skill' ||
      node.type === 'parallel' ||
      node.type === 'retry' ||
      node.type === 'timeout' ||
      node.type === 'cooldown' ||
      node.type === 'delay' ||
      node.type === 'until');

  // 没选中节点时整块收起（不占右栏空间，也不用显示空的「详情」）
  if (!node) {
    return null;
  }

  return (
    <div className="flex min-h-0 flex-col" data-testid="policy-inspector">
      <div className="flex shrink-0 items-center gap-1.5 border-b border-line px-2 py-1 text-badge font-medium text-fg">
        <SlidersHorizontal className="size-3.5 text-dim" strokeWidth={1.75} />
        详情
      </div>
      {!node ? (
        <div className="px-2 py-2 text-badge text-faint">未选择节点</div>
      ) : (
        <div className="min-h-0 flex-1 space-y-3 overflow-auto px-2 py-2">
          <Section title="描述">
            <div className="space-y-1">
              <div className="space-y-0.5">
                <label htmlFor={labelId} className="text-[10px] text-faint">
                  名称
                </label>
                <input
                  id={labelId}
                  value={node.label}
                  placeholder={policyTypeMeta(node.type).label}
                  onChange={(event) => onChange({ label: event.target.value })}
                  className={POLICY_INPUT_CLS}
                />
              </div>
              <div className="space-y-0.5">
                <label htmlFor={typeId} className="text-[10px] text-faint">
                  类型
                </label>
                <select
                  id={typeId}
                  value={node.type}
                  disabled={isRoot}
                  title={isRoot ? '根节点是文档入口，不能改类型，只能挂 1 个顶层逻辑节点' : undefined}
                  onChange={(event) => {
                    // 换类型时参数词表完全不同：直接重置成该类型的默认参数，不把旧字段带过去
                    const next = event.target.value;
                    onChange({ type: next, params: { ...policyTypeMeta(next).defaultParams } });
                  }}
                  className={POLICY_INPUT_CLS}
                >
                  {!POLICY_NODE_GROUPS.some((group) => group.items.some((item) => item.type === node.type)) ? (
                    <option value={node.type}>{node.type}</option>
                  ) : null}
                  {POLICY_NODE_GROUPS.map((group) => (
                    <optgroup key={group.label} label={group.label}>
                      {group.items.map((item) => (
                        <option key={item.type} value={item.type}>
                          {item.label}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </div>
              {isRoot ? null : (
              <div className="space-y-0.5">
                <label htmlFor={priorityId} className="text-[10px] text-faint">
                  优先级
                </label>
                <input
                  id={priorityId}
                  type="number"
                  min={POLICY_PRIORITY_MIN}
                  max={POLICY_PRIORITY_MAX}
                  step={1}
                  value={node.priority ?? 0}
                  title="同级排序：数值大的先执行；守卫的条件固定第一"
                  onChange={(event) => {
                    const value = Number(event.target.value);
                    if (Number.isFinite(value)) onChange({ priority: Math.trunc(value) });
                  }}
                  className={POLICY_INPUT_CLS}
                />
              </div>
              )}
            </div>
          </Section>

          {isRoot && workflowRoot ? (
            <Section title="Tick">
              <PolicyTickSetting workflowRoot={workflowRoot} compact />
            </Section>
          ) : null}

          {issues.length > 0 ? (
            <Section title="校验">
              <ul data-testid="policy-node-issues" className="space-y-0.5">
                {issues.map((issue) => (
                  <li key={issue} className="text-[10px] leading-snug text-failed">
                    {issue}
                  </li>
                ))}
              </ul>
            </Section>
          ) : null}

          {hasParams ? (
            <Section
              title="参数"
              action={
                onResetParams ? (
                  <GhostButton
                    testId="policy-reset-params"
                    label="恢复默认参数"
                    title="参数恢复为该类型默认值"
                    onClick={onResetParams}
                  >
                    <RotateCcw className="size-3" />
                    恢复默认
                  </GhostButton>
                ) : null
              }
            >
              <PolicyNodeFields
                node={node}
                recognizerLabels={recognizerLabels}
                onChange={(params) => onChange({ params })}
              />
            </Section>
          ) : null}

          <Section title="运行">
            <div className="space-y-0.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] text-faint">状态</span>
                <span className="text-dim">{POLICY_STATUS_LABELS[status] ?? status}</span>
              </div>
              {runtime && runtime.ms > 0 ? (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] text-faint">耗时</span>
                  <span className="font-mono text-dim" data-testid="policy-inspector-ms">
                    {runtime.ms} ms
                  </span>
                </div>
              ) : null}
              {runtime && runtime.totalMs > runtime.ms ? (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] text-faint">总耗时</span>
                  <span className="font-mono text-dim" data-testid="policy-inspector-total-ms">
                    {runtime.totalMs} ms
                  </span>
                </div>
              ) : null}
              {runtime?.error ? (
                <div className="space-y-0.5">
                  <div className="text-[10px] text-faint">失败原因</div>
                  <div
                    data-testid="policy-inspector-error"
                    title={runtime.error}
                    className="break-words text-[10px] leading-snug text-failed"
                  >
                    {runtime.error}
                  </div>
                </div>
              ) : null}
            </div>
          </Section>

          <Section title="结构">
            <div className="space-y-2">
              {parentOptions && onReparent && parentOptions.length > 0 ? (
                <div className="min-w-0 space-y-0.5">
                  <label htmlFor={parentId} className="text-[10px] text-faint">
                    父节点
                  </label>
                  <select
                    id={parentId}
                    data-testid="policy-parent-select"
                    value={parentOptions.find((item) => item.current)?.id ?? ''}
                    onChange={(event) => {
                      if (event.target.value) {
                        onReparent(event.target.value);
                      }
                    }}
                    className={cn(POLICY_INPUT_CLS, 'min-w-0')}
                  >
                    {parentOptions.map((item) => (
                      <option key={item.id} value={item.id} title={item.label} className="bg-canvas text-fg">
                        {parentOptionLabel(item)}
                        {item.current ? '（当前）' : ''}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}

              <GhostButton
                onClick={onRemove}
                label={`删除节点 ${policyNodeDisplayLabel(node)}`}
                disabled={Boolean(removeBlockedReason)}
                title={removeBlockedReason ?? '删除这个节点（连同子树）'}
              >
                删除节点
              </GhostButton>
            </div>
          </Section>
        </div>
      )}
    </div>
  );
}
