/**
 * 顶部工具条里的运行/停止按钮 —— **所有类型共用同一套样式**（和流程画布那个 ▶ / ■ 一样）。
 *
 * 按钮本身不碰任何类型逻辑：执行适配器由当前文档面板注册（`useWorkflowExecution`），
 * 这里只负责画按钮、把不可用原因放进 tooltip。
 */
import { Play, Square } from 'lucide-react';
import { type ReactNode } from 'react';

import { IconGhostButton } from '@/layout/shell/PanelShell';
import { useExecutionStore } from '@/stores/execution.store';

export function WorkflowRunControl({ kind }: { kind: 'policy' | 'jev' }): ReactNode {
  const execution = useExecutionStore((state) => state.executions[kind]);
  if (!execution) {
    return null;
  }
  const device = execution.deviceName ?? '当前设备';
  const running = execution.running;
  const reason = running ? execution.stopBlockedReason : execution.startBlockedReason;
  const title =
    reason ?? (running ? `停止${execution.label}（${device}）` : `运行${execution.label}（${device}）`);
  return (
    <IconGhostButton
      active={running}
      disabled={Boolean(reason)}
      onClick={running ? execution.stop : execution.start}
      title={title}
      label={running ? `停止${execution.label}` : `运行${execution.label}`}
    >
      {running ? (
        <Square className="size-3.5" strokeWidth={1.75} />
      ) : (
        <Play className="size-3.5" strokeWidth={1.75} />
      )}
    </IconGhostButton>
  );
}
