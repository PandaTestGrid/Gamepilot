/**
 * 连线写操作：连线 / 断线 / 插到某个模块前面 / 入线查询。
 *
 * 所有写操作都走 \pplyEdges\（线性化 + 结构校验）—— 非法连线返回中文原因，不静默降级。
 */
import { defaultSourceHandle, isBlockMark, parseBlocks, structureFail, structureOk, type StructureResult } from '@/lib/flow/flow-structure-core';
import { isBranchSourceHandle, normalizeTargetHandle, sourcePortsForStep, type FlowSourceHandleId } from '@/lib/flow/flow-step-ports';
import { isTriggerType } from '@/lib/flow/flow-step-meta';
import type { FlowStep } from '@/types';

import { flowEdges } from './edges';
import { lastContentInRange } from './legacy';
import { linearizeFlow } from './linearize';
import type { FlowEdge } from './types';

/** 线性化 + 结构校验：连线的写操作统一走这里。 */
function applyEdges(steps: readonly FlowStep[], edges: readonly FlowEdge[]): StructureResult {
  return linearizeFlow(steps, edges);
}
// ---------------------------------------------------------------------------
// 写操作：连线 / 断线 / 插到某个模块前面
// ---------------------------------------------------------------------------

function rejectConnect(
  steps: readonly FlowStep[],
  sourceId: string,
  targetId: string,
  sourceHandle: FlowSourceHandleId,
): string | null {
  if (sourceId === targetId) {
    return '不能把模块连到它自己';
  }
  const byId = new Map(steps.map((step) => [step.id, step]));
  const source = byId.get(sourceId);
  const target = byId.get(targetId);
  if (!source || !target) {
    return '找不到要连接的模块';
  }
  if (isTriggerType(target.type)) {
    return '触发器是链的起点，不能作为连线终点';
  }
  if (source.type === 'end') {
    return '「结束」没有出口：它到此为止，后面不用也不能再接步骤';
  }
  if (source.type === 'loopbreak') {
    return '「跳出循环」没有出口：它会直接跳到循环后面';
  }
  if (isBlockMark(source.type) || isBlockMark(target.type)) {
    return '这是「条件 / 循环」的结构标记，不能直接连线';
  }
  if (!sourcePortsForStep(source).some((port) => port.id === sourceHandle)) {
    return '这个出口不属于该模块';
  }
  return null;
}

/** 接回循环头：只有"循环体里某个条件的某一支末尾"能这么连（= 这一支走完再来一遍）。 */
/**
 * 「接回循环开头」的线：从条件某一支的最后一步拉回去 = 这一支走完再循环一次
 * （引擎用 `_loopRepeat` 表达）。不是条件分支的情况返回 null，按普通连线处理
 * （循环体末尾 → 循环头 = 循环正常的回线）。
 */
function connectLoopRepeat(
  initialSteps: readonly FlowStep[],
  sourceId: string,
  sourceHandle: FlowSourceHandleId,
  loopId: string,
  initialEdges: readonly FlowEdge[],
): StructureResult | null {
  // 先按现有连线把结构摆正：还没接进主链的循环，它的循环体可能还原样堆在循环后面，
  // 这时按数组下标判断会误判成「不在循环体里」。摆正之后再判断。
  let steps = initialSteps;
  let edges = initialEdges;
  const normalized = linearizeFlow(initialSteps, initialEdges);
  if (normalized.ok) {
    steps = normalized.steps;
    edges = flowEdges(normalized.steps);
  }
  const byId = new Map(steps.map((step) => [step.id, step]));
  const loop = byId.get(loopId);
  if (!loop || loop.type !== 'loop') {
    return structureFail('只能接回外层的循环');
  }
  const sourceIndex = steps.findIndex((step) => step.id === sourceId);
  const blocks = parseBlocks(steps);
  const loopBlock = blocks.find((block) => block.kind === 'loop' && block.headId === loopId);
  if (!loopBlock || sourceIndex <= loopBlock.headIndex || sourceIndex >= loopBlock.endIndex) {
    return structureFail(
      '接回循环头要从循环体里的最后一步拉线：先把循环的「进入」口连到循环体的第一步，再把这支的末尾接回循环头',
    );
  }
  const condBlock = blocks.find(
    (block) =>
      block.kind === 'cond' &&
      block.headIndex > loopBlock.headIndex &&
      block.endIndex < loopBlock.endIndex &&
      sourceIndex >= block.headIndex &&
      sourceIndex < block.endIndex,
  );
  if (!condBlock) {
    return null;
  }
  // 从条件自己身上拉线时，看拉的是哪个出口；从分支里的模块拉线时看它在哪一支
  const inElse =
    sourceId === condBlock.headId
      ? sourceHandle === 'else'
      : condBlock.elseIndex !== null && sourceIndex > condBlock.elseIndex;
  const branchEnd = inElse ? condBlock.endIndex : (condBlock.elseIndex ?? condBlock.endIndex);
  const branchStart = inElse ? (condBlock.elseIndex ?? condBlock.endIndex) + 1 : condBlock.headIndex + 1;
  const branchTail = lastContentInRange(steps, branchStart, branchEnd);
  if (branchTail && branchTail.id !== sourceId) {
    return structureFail('接回循环的线要从这一支的最后一步拉出来');
  }
  if (!branchTail && sourceId !== condBlock.headId) {
    return structureFail('只有「条件」的某一支能接回循环开头');
  }
  // 一个条件只能有一支再循环：先把这一支/那一支原有的回线清掉
  const drop = new Set<string>();
  for (let i = condBlock.headIndex; i <= condBlock.endIndex; i += 1) {
    const step = steps[i];
    if (!step) {
      continue;
    }
    const nested = blocks.some(
      (block) =>
        block.headIndex > condBlock.headIndex &&
        block.endIndex < condBlock.endIndex &&
        i > block.headIndex &&
        i < block.endIndex,
    );
    if (!nested) {
      drop.add(step.id);
    }
  }
  const next: FlowEdge[] = [
    ...edges.filter(
      (edge) =>
        !(edge.target === loopId && drop.has(edge.source)) &&
        !(edge.source === sourceId && edge.sourceHandle === sourceHandle),
    ),
    { source: sourceId, sourceHandle, target: loopId },
  ];
  return applyEdges(steps, next);
}

export function connectFlowSteps(
  steps: readonly FlowStep[],
  sourceId: string,
  targetId: string,
  sourceHandle: string | null | undefined,
  targetHandle?: string | null,
): StructureResult {
  const handle: FlowSourceHandleId = isBranchSourceHandle(sourceHandle) ? sourceHandle : 'out';
  const reject = rejectConnect(steps, sourceId, targetId, handle);
  if (reject) {
    return structureFail(reject);
  }
  const target = steps.find((step) => step.id === targetId)!;
  const edges = flowEdges(steps);
  const toBack = normalizeTargetHandle(target.type, targetHandle) === 'back';
  // 入口可以合流（多条线接同一个模块），但同一个模块不能用自己的两个出口接同一步：
  // 新线落下时，把"同一个来源、同一个目标"的旧线换掉（例如循环的「下一步」换成「进入」）。
  const base = edges.filter(
    (edge) => !(edge.source === sourceId && (edge.sourceHandle === handle || edge.target === targetId)),
  );
  if (toBack) {
    const repeat = connectLoopRepeat(steps, sourceId, handle, targetId, base);
    if (repeat) {
      return repeat;
    }
  }
  const added: FlowEdge[] = [...base, { source: sourceId, sourceHandle: handle, target: targetId }];
  return applyEdges(steps, added);
}

/** 断开一条线：只是不连了，下游变成「未接入」，绝不自动接上别的。 */
export function disconnectFlowSteps(
  steps: readonly FlowStep[],
  edge: {
    readonly sourceId: string;
    readonly targetId?: string | null;
    readonly sourceHandle?: string | null;
  },
): StructureResult {
  const handle: FlowSourceHandleId = isBranchSourceHandle(edge.sourceHandle) ? edge.sourceHandle : 'out';
  const edges = flowEdges(steps);
  const remaining = edges.filter(
    (item) =>
      !(
        item.source === edge.sourceId &&
        item.sourceHandle === handle &&
        (!edge.targetId || item.target === edge.targetId)
      ),
  );
  if (remaining.length === edges.length) {
    return structureOk([...steps]);
  }
  return applyEdges(steps, remaining);
}

/** 把已有模块插到某个模块前面：原来接向它的线改接新模块，新模块再接到它。 */
export function insertStepBeforeFlowStep(
  steps: readonly FlowStep[],
  stepId: string,
  anchorId: string,
): StructureResult {
  if (stepId === anchorId) {
    return structureFail('不能把模块连到它自己');
  }
  const byId = new Map(steps.map((step) => [step.id, step]));
  const step = byId.get(stepId);
  const anchor = byId.get(anchorId);
  if (!step || !anchor) {
    return structureFail('找不到要连接的模块');
  }
  if (isTriggerType(anchor.type)) {
    return structureFail('触发器之前不能再插入模块');
  }
  if (isBlockMark(step.type) || isBlockMark(anchor.type)) {
    return structureFail('这是「条件 / 循环」的结构标记，不能直接连线');
  }
  const handle = defaultSourceHandle(step.type);
  const edges = flowEdges(steps)
    .filter((edge) => edge.target !== stepId)
    .map((edge) => (edge.target === anchorId ? { ...edge, target: stepId } : edge));
  const next: FlowEdge[] = [
    ...edges.filter((edge) => !(edge.source === stepId && edge.sourceHandle === handle)),
    { source: stepId, sourceHandle: handle, target: anchorId },
  ];
  return applyEdges(steps, next);
}

/** 当前接到某个步骤上的入线（画布/测试用来判断"未连线"）。 */
export function flowIncomingEdges(steps: readonly FlowStep[]): Map<string, FlowEdge[]> {
  const result = new Map<string, FlowEdge[]>();
  for (const edge of flowEdges(steps)) {
    const list = result.get(edge.target) ?? [];
    list.push(edge);
    result.set(edge.target, list);
  }
  return result;
}

