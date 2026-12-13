/**
 * 工作流类型的图标：像代码编辑器按文件类型给标签/列表配图标一样，
 * 行为树 / Jev / 流程 各用一个固定图标（颜色跟随外部文字色，不单独上色）。
 *
 * 图标与类型的对应放在这里而不是 `lib/workflow-type.ts`：那边是纯常量与收窄，
 * 不引入 React / lucide；页签、新建表单、右栏列表共用同一个组件。
 */
import { ListChecks, ListTree, Sparkles, type LucideIcon } from 'lucide-react';
import { type ReactNode } from 'react';

import type { WorkflowType } from '@/lib/workflow/workflow-type';
import { cn } from '@/lib/utils';

const TYPE_ICONS: Readonly<Record<WorkflowType, LucideIcon>> = {
  /** 行为树 = 策略编辑器 */
  policy: ListTree,
  /** Jev = LLM 自动（与设置里的「Jev 模型」同一个 Sparkles） */
  jev: Sparkles,
  /** 流程 = 流程画布（步骤清单） */
  flow: ListChecks,
};

export function WorkflowTypeIcon({ type, className }: { type: WorkflowType; className?: string }): ReactNode {
  const Icon = TYPE_ICONS[type];
  return (
    <Icon
      data-testid="workflow-type-icon"
      data-type={type}
      aria-hidden="true"
      strokeWidth={1.75}
      className={cn('size-3 shrink-0', className)}
    />
  );
}
