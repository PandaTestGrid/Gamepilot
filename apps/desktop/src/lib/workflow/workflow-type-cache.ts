/**
 * 工作流类型的界面侧缓存（按工作流目录）。
 *
 * 类型绑在文件上、运行期不会变：记住一次，切工作区/工作流时即使引擎还没回
 * `project.get`、工作区列表也还没刷新，也**不会把 Jev / 行为树先按流程打开**。
 * 只是显示兜底；引擎 `project.get` 回的 `type` 永远优先。
 */
import { workflowRootKey } from '@/lib/workflow/workflow-root';
import type { WorkflowType } from '@/lib/workflow/workflow-type';

const cache = new Map<string, WorkflowType>();

export function rememberWorkflowType(root: string, type: WorkflowType): void {
  const key = workflowRootKey(root);
  if (key) {
    cache.set(key, type);
  }
}

export function cachedWorkflowType(root: string): WorkflowType | undefined {
  const key = workflowRootKey(root);
  return key ? cache.get(key) : undefined;
}
