/**
 * 工作流类型：「行为树 / Jev / 流程」（新建工作流时选，决定一开始打开哪个编辑器）。
 *
 * 纯常量与收窄，不依赖 store / 组件：
 *   - 类型值落盘在 workflow.json 清单的 `type`（不是 graph.json 的 defaults），由引擎创建时写，前端只读；
 *   - 类型**绑在文件上**：打开哪个工作流，主编辑区就按它的类型直接打开对应编辑器
 *     （不再有「策略 / Jev」固定页签）；
 *   - 老引擎 / 老工作流没有这个字段 → 一律按 `'flow'`（流程）兜底。
 */

export type WorkflowType = 'policy' | 'jev' | 'flow';

/** 新建表单里的顺序：状态机 → 行为树 → Jev（默认选状态机）。 */
export const WORKFLOW_TYPES: readonly WorkflowType[] = ['flow', 'policy', 'jev'];

/** 界面文案（只有类型名，不写用途说明）。 */
export const WORKFLOW_TYPE_LABELS: Readonly<Record<WorkflowType, string>> = {
  policy: '行为树',
  jev: 'AI',
  flow: '状态机',
};

/** 悬浮提示（按需查看，不写在界面上）。 */
export const WORKFLOW_TYPE_HINTS: Readonly<Record<WorkflowType, string>> = {
  flow: '按步骤 / 连线执行',
  policy: '识别条件 + 动作，按分支决策',
  jev: '大模型看画面决策',
};

export function isWorkflowType(value: unknown): value is WorkflowType {
  return value === 'policy' || value === 'jev' || value === 'flow';
}

/** 引擎返回的 `type`（外部数据）：缺失 / 非法 → `'flow'`（老引擎没有这个字段）。 */
export function workflowTypeOf(value: unknown): WorkflowType {
  return isWorkflowType(value) ? value : 'flow';
}
