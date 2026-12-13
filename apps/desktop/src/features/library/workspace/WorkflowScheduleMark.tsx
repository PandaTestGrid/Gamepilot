import { Timer } from 'lucide-react';
import { useGraphStore, graphForWorkflowRoot } from '@/stores/graph.store';
import { useDeviceStore } from '@/stores/device.store';
import type { WorkflowSummary } from '@/lib/rpc';

/** Configured automation marker, not a claim that the device scheduler is armed. */
export function WorkflowScheduleMark({ workflow }: { workflow: WorkflowSummary }) {
  const activeId = useDeviceStore((state) => state.activeId ?? '');
  const step = useGraphStore((state) => graphForWorkflowRoot(state, workflow.root, activeId)?.flow?.steps[0]);
  const kind = step
    ? !step.disabled && step.params?.auto !== false && (step.type === 'schedule' || step.type === 'interval') ? step.type : undefined
    : workflow.autoTrigger;
  if (!kind) return null;
  const label = kind === 'schedule' ? '已启用定时触发' : '已启用间隔触发';
  const Icon = Timer;
  return <span title={label} aria-label={label} className="inline-flex shrink-0 items-center text-brand"><Icon className="size-3" /></span>;
}
