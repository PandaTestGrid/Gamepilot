/** 工作区面板的样式常量与共享类型（从 WorkspacePanel.tsx 拆出，纯常量，无行为）。 */

export const ICON = 'grid size-6 shrink-0 place-items-center rounded-sm text-dim hover:bg-raised hover:text-fg';
/** 列表里的一行：行高与树里的行一致（h-[26px]、gap-1.5、px-2），列表看起来才是一套 */
export const LIST_ROW = 'flex h-[26px] w-full min-w-0 items-center gap-1.5 px-2 text-left text-badge';
/** 工作流行：左边缩进到工作区名字之后；当前那条给一层**低对比**的深灰底（不整行变蓝） */
export const WORKFLOW_ROW = 'flex h-[26px] w-full min-w-0 items-center gap-1.5 pr-2 pl-7 text-badge';
/** 工作流行悬停出来的小图标按钮 */
export const ROW_ICON = 'rounded-sm text-faint hover:bg-raised hover:text-fg';
export const CONFIRM_BUTTON =
  'shrink-0 rounded-sm border border-line px-1.5 py-0.5 text-badge text-dim hover:bg-raised hover:text-fg';
/** 行内表单的按钮：主按钮撑满 + 取消固定宽（同 `RecordOverlay` 的「保存 / 取消」）。
 *  组合宽度小于内容时**按钮自己不会被压**（`shrink-0`）—— 之前「取 / 消」被压成竖排两个字就是这么来的。 */
export const PRIMARY_BUTTON =
  'h-6 min-w-0 flex-1 truncate rounded-sm bg-brand px-2 text-badge font-medium text-[#0b0d12] hover:opacity-90 disabled:opacity-50';
export const CANCEL_BUTTON =
  'h-6 shrink-0 rounded-sm border border-line px-2 text-badge text-dim hover:bg-raised hover:text-fg';

/** 添加工作区：`pick` = 正在挑目录（原生对话框拿不到时那里就是手输兜底） */
export type AddStep = 'closed' | 'pick';
