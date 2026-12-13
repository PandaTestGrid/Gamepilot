/**
 * 面板把「怎么执行」注册到顶部工具条（见 `stores/execution.store.ts`）。
 *
 * - 挂载/更新时注册，卸载时注销；
 * - 传 `null` 表示当前文档没有可执行的东西（工具条就不画运行按钮）。
 */
import { useEffect } from 'react';

import {
  useExecutionStore,
  type WorkflowExecution,
  type WorkflowExecutionKind,
} from '@/stores/execution.store';

export function useWorkflowExecution(kind: WorkflowExecutionKind, execution: WorkflowExecution | null): void {
  const setExecution = useExecutionStore((state) => state.setExecution);
  useEffect(() => {
    setExecution(kind, execution);
    return () => setExecution(kind, null);
  }, [kind, execution, setExecution]);
}
