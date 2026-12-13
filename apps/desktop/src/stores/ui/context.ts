/**
 * 录制/录制引导用到的会话桥：当前工作流、错误提示、设备就绪判断。
 *
 * 只走 session 的叶子句柄（\stores/session/access\），不 import session.store（避免模块环）。
 */
import {
  currentWorkflowRootOrEmpty,
  reportSessionError,
  sessionHandleOrNull,
} from '@/stores/session/access';
/** 录制要落盘进当前工作流（模板 → `templates/`、识别器 → `workflow.json`、边/步骤 → 内容文件）。 */
export const NO_WORKFLOW_HINT = '还没有工作流：先在左栏新建一个工作流';

/** 当前工作流目录；空串 = 没选工作流（会话模块没加载时也按"没有"处理）。 */
export function currentWorkflowRoot(): string {
  return currentWorkflowRootOrEmpty();
}

export function noWorkflowHint(): void {
  reportSessionError(NO_WORKFLOW_HINT);
}

/** 会话是否就绪（会话模块没加载时一律按"没连"处理）。 */
export function sessionReady(deviceId: string): boolean {
  return sessionHandleOrNull()?.getState().isReady(deviceId) ?? false;
}

