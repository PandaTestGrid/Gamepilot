import { collectRecognizerUsage, describeRecognizerUsage, nodeRef } from '@/lib/recognizer/recognizer-usage';
import type { RecognizerView } from '@/types';

const statusLabels = { confirmed: '稳定', pending: '待确认', idle: '未命中' } as const;

export function materialItemState(
  item: RecognizerView,
  graph: Parameters<typeof collectRecognizerUsage>[0],
  togglePending: boolean,
) {
  const enabled = item.enabled !== false;
  const tone = !enabled ? 'idle' : item.state === 'confirmed' ? 'confirmed' : item.state === 'pending' ? 'pending' : 'idle';
  const usage = collectRecognizerUsage(graph, item.label);
  return {
    enabled,
    togglePending,
    pass: enabled && item.score >= item.threshold,
    tone,
    stateLabel: enabled ? statusLabels[tone] : '已关闭',
    usage,
    blocked: usage.total > 0,
    usageText: describeRecognizerUsage(usage),
    jumpTargets: [
      ...usage.flowSteps.map((step) => ({ id: step.id, label: `模块 · ${step.label}（${step.id}）` })),
      ...usage.nodes.map((node) => ({ id: node.id, label: `界面 · ${nodeRef(node)}` })),
    ],
  } as const;
}

export type MaterialItemState = ReturnType<typeof materialItemState>;

export function nextMaterialTarget(targets: MaterialItemState['jumpTargets'], selectedNodeId: string | null): string | undefined {
  if (!targets.length) return undefined;
  const selected = targets.findIndex((target) => target.id === selectedNodeId);
  return targets[(selected + 1) % targets.length]?.id;
}
