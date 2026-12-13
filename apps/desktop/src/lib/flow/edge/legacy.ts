/**
 * 老画布推导（只在没有 \_out\ 的老文件、以及迁移时用一次）。
 */
import { coerceStr } from '@/lib/coerce';
import { isHiddenFlowMark } from '@/lib/flow/flow-hidden';
import { hasFlowInLink, isFlowStepPendingLink } from '@/lib/flow/flow-pending-link';
import { condLoopRepeat, parseBlocks, type BlockSpan } from '@/lib/flow/flow-structure-core';
import type { FlowSourceHandleId } from '@/lib/flow/flow-step-ports';
import type { FlowStep } from '@/types';

import type { FlowEdge } from './types';
// ---------------------------------------------------------------------------
// 老的推导（只在没有 `_out` 的老文件、以及迁移时用一次）
// ---------------------------------------------------------------------------

export function lastContentInRange(steps: readonly FlowStep[], from: number, to: number): FlowStep | undefined {
  for (let i = to - 1; i >= from; i -= 1) {
    const step = steps[i];
    if (!step || isHiddenFlowMark(step.type) || step.type === 'loopbreak' || isFlowStepPendingLink(step)) {
      continue;
    }
    return step;
  }
  return undefined;
}

function loopHeadOf(steps: readonly FlowStep[], loopend: FlowStep): FlowStep | undefined {
  const back = coerceStr(loopend.params?.back);
  return steps.find((step) => step.id === back && step.type === 'loop');
}

/**
 * 块结束之后接到哪：可见下一步，或所在循环头（再循环）。
 *
 * 遇到 `else` 必须整段跳过「否则」支（跳到配对的 condend 之后），不能把它当透明标记继续往后扫：
 * 走到 `else` 说明这是外层条件「成立」支的末尾，再往后都是外层的「否则」支，
 * 它们不是这一支的后续。
 */
function continueAfter(
  steps: readonly FlowStep[],
  fromIndex: number,
): { target: FlowStep; backToLoop: boolean } | null {
  const elseEndById = new Map<number, number>();
  for (const block of parseBlocks(steps)) {
    if (block.kind === 'cond' && block.elseIndex !== null) {
      elseEndById.set(block.elseIndex, block.endIndex);
    }
  }
  for (let i = fromIndex; i < steps.length; i += 1) {
    const step = steps[i]!;
    if (step.type === 'loopend') {
      const head = loopHeadOf(steps, step);
      return head ? { target: head, backToLoop: true } : null;
    }
    if (step.type === 'else') {
      const endIndex = elseEndById.get(i);
      if (endIndex === undefined) {
        continue;
      }
      // 整段「否则」支跳过：它是外层条件另一条支，不属于当前这一支的后续
      i = endIndex;
      continue;
    }
    if (step.type === 'condend') {
      continue;
    }
    if (isFlowStepPendingLink(step)) {
      return null;
    }
    return { target: step, backToLoop: false };
  }
  return null;
}

/** 老画布推导出来的全部连线（含按顺序补出来的线和循环回线）。只在迁移 / 老文件渲染时用。 */
export function legacyFlowEdges(steps: readonly FlowStep[]): FlowEdge[] {
  const edges = new Map<string, FlowEdge>();
  const add = (source: FlowStep, sourceHandle: FlowSourceHandleId, target: FlowStep): void => {
    edges.set(`${source.id}|${sourceHandle}|${target.id}`, {
      source: source.id,
      sourceHandle,
      target: target.id,
    });
  };

  const addLoopEdges = (block: BlockSpan): void => {
    const head = steps[block.headIndex]!;
    const end = steps[block.endIndex]!;
    const bodyFirst = block.headIndex + 1 < block.endIndex ? steps[block.headIndex + 1] : undefined;
    const bodyLast = block.headIndex + 1 < block.endIndex ? steps[block.endIndex - 1] : undefined;
    if (bodyFirst && !isFlowStepPendingLink(bodyFirst)) {
      add(head, 'body', bodyFirst);
    }
    if (
      bodyFirst &&
      bodyLast &&
      !isFlowStepPendingLink(bodyFirst) &&
      !isHiddenFlowMark(bodyLast.type) &&
      bodyLast.type !== 'loopbreak' &&
      bodyLast.type !== 'end' &&
      bodyLast.id !== end.id &&
      !isFlowStepPendingLink(bodyLast) &&
      !isFlowStepPendingLink(head)
    ) {
      add(bodyLast, 'out', head);
    }
    const afterLoop = continueAfter(steps, block.endIndex + 1);
    if (afterLoop && !afterLoop.backToLoop) {
      add(head, 'out', afterLoop.target);
    }
  };

  const addCondEdges = (block: BlockSpan): void => {
    const head = steps[block.headIndex]!;
    const afterBlock = continueAfter(steps, block.endIndex + 1);
    const thenRepeats = condLoopRepeat(head) !== 'else';
    const elseRepeats = condLoopRepeat(head) !== 'then';
    const thenStart = block.headIndex + 1;
    const thenStop = block.elseIndex ?? block.endIndex;
    const thenFirst = thenStart < thenStop ? steps[thenStart] : undefined;
    const thenLast = lastContentInRange(steps, thenStart, thenStop);
    /** 画布只画用户亲手画的那条汇合线：块后那一步要从某一支接上去过，才画那一条。 */
    const addContinue = (source: FlowStep, handle: FlowSourceHandleId, repeats: boolean): void => {
      if (!afterBlock || !repeats) {
        return;
      }
      if (!afterBlock.backToLoop && !hasFlowInLink(afterBlock.target, source.id, handle)) {
        return;
      }
      add(source, handle, afterBlock.target);
    };
    if (thenFirst && thenFirst.type !== 'loopbreak' && !isFlowStepPendingLink(thenFirst)) {
      add(head, 'then', thenFirst);
    } else if (!thenFirst) {
      addContinue(head, 'then', thenRepeats);
    }
    if (thenLast && thenLast.type !== 'end' && !isFlowStepPendingLink(thenLast)) {
      addContinue(thenLast, 'out', thenRepeats);
    }
    if (block.elseIndex !== null) {
      const elseFirst = block.elseIndex + 1 < block.endIndex ? steps[block.elseIndex + 1] : undefined;
      const elseLast = lastContentInRange(steps, block.elseIndex + 1, block.endIndex);
      if (elseFirst && elseFirst.type !== 'loopbreak' && !isFlowStepPendingLink(elseFirst)) {
        add(head, 'else', elseFirst);
      } else if (!elseFirst) {
        addContinue(head, 'else', elseRepeats);
      }
      if (elseLast && elseLast.type !== 'end' && !isFlowStepPendingLink(elseLast)) {
        addContinue(elseLast, 'out', elseRepeats && elseLast.type !== 'loopbreak');
      }
    } else if (elseRepeats && (thenFirst || afterBlock?.backToLoop)) {
      addContinue(head, 'else', true);
    }
  };

  for (const block of parseBlocks(steps)) {
    if (block.kind === 'parallel') {
      const head = steps[block.headIndex]!;
      const after = continueAfter(steps, block.endIndex + 1);
      if (after && !after.backToLoop) add(head, 'out', after.target);
      for (const branch of block.branches ?? []) {
        const first = steps
          .slice(branch.markerIndex + 1, branch.endIndex)
          .find((item) => !isHiddenFlowMark(item.type));
        if (first) add(head, `branch${branch.branch}` as FlowSourceHandleId, first);
      }
      continue;
    }
    if (block.kind === 'loop') {
      addLoopEdges(block);
      continue;
    }
    addCondEdges(block);
  }

  const skipSequential = (from: FlowStep, to: FlowStep): boolean =>
    isHiddenFlowMark(from.type) ||
    isHiddenFlowMark(to.type) ||
    from.type === 'parallel' ||
    from.type === 'end' ||
    from.type === 'cond' ||
    from.type === 'loop' ||
    from.type === 'loopbreak' ||
    from.type === 'else' ||
    from.type === 'condend' ||
    from.type === 'loopend' ||
    to.type === 'else' ||
    to.type === 'condend' ||
    to.type === 'loopend';

  for (let i = 0; i < steps.length - 1; i += 1) {
    const from = steps[i]!;
    const to = steps[i + 1]!;
    if (isFlowStepPendingLink(to) || skipSequential(from, to)) {
      continue;
    }
    add(from, 'out', to);
  }

  return [...edges.values()];
}

