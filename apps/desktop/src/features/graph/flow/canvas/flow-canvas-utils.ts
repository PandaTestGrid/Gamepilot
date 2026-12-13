/** 画布常量与小工具（从 FlowCanvas.tsx 拆出，纯函数/常量）。 */
import { FlowStepNode } from '@/features/graph/flow/FlowStepNode';
import type { FlowStep } from '@/types';

export const nodeTypes = { flowStep: FlowStepNode };

export const DISCONNECT_NOTICE = '已断开：下游模块变成「未接入」（位置不变），拖到别处即可重新接入';

export function selectionKey(ids: readonly string[]): string {
  return [...ids].sort().join('|');
}

export function stepsSignature(steps: readonly FlowStep[]): string {
  return steps.map((step) => `${step.id}:${step.type}:${step.disabled ? 1 : 0}`).join('|');
}
