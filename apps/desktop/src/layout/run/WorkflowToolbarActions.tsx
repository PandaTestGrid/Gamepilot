/**
 * 顶部工具条里的**文档级动作按钮**（自动排列等）——和流程工具条同一套图标按钮。
 *
 * 动作由当前文档面板注册（`useWorkflowToolbarActions`）；这里只负责画按钮、把不可用原因放进 tooltip。
 */
import { Workflow } from 'lucide-react';
import { type ReactNode } from 'react';

import { IconGhostButton } from '@/layout/shell/PanelShell';
import { useExecutionStore, type WorkflowToolbarAction } from '@/stores/execution.store';

function iconOf(action: WorkflowToolbarAction): ReactNode {
  switch (action.icon) {
    case 'auto-layout':
      return <Workflow className="size-3.5" strokeWidth={1.75} />;
  }
}

export function WorkflowToolbarActions({ kind }: { kind: 'policy' | 'jev' }): ReactNode {
  const actions = useExecutionStore((state) => state.toolbarActions[kind]);
  if (!actions || actions.length === 0) {
    return null;
  }
  return (
    <>
      {actions.map((action) => (
        <IconGhostButton
          key={action.id}
          disabled={Boolean(action.disabledReason)}
          onClick={action.run}
          title={action.disabledReason ?? action.title}
          label={action.title}
        >
          {iconOf(action)}
        </IconGhostButton>
      ))}
    </>
  );
}
