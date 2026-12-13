/**
 * 面板把「文档级动作按钮」注册到顶部工具条（见 `stores/execution.store.ts`）。
 *
 * - 挂载/更新时注册，卸载时注销；
 * - 传空数组表示没有额外动作（工具条只画运行/停止）。
 */
import { useEffect } from 'react';

import {
  useExecutionStore,
  type WorkflowExecutionKind,
  type WorkflowToolbarAction,
} from '@/stores/execution.store';

export function useWorkflowToolbarActions(
  kind: WorkflowExecutionKind,
  actions: readonly WorkflowToolbarAction[],
): void {
  const setToolbarActions = useExecutionStore((state) => state.setToolbarActions);
  useEffect(() => {
    setToolbarActions(kind, actions);
    return () => setToolbarActions(kind, null);
  }, [kind, actions, setToolbarActions]);
}
