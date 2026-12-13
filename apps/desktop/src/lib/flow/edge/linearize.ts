/**
 * 线性化：图（steps + 显式连线）→ 引擎要的线性 steps 数组。
 */
import { isBlockMark, parseBlocks, structureFail, structureOk, validateFlowSteps, type BlockSpan, type StructureResult } from '@/lib/flow/flow-structure-core';
import { withFlowPendingLink } from '@/lib/flow/flow-pending-link';
import { createStepIdFactory } from '../flow-step-id';
import { isTriggerType } from '@/lib/flow/flow-step-meta';
import { parallelBranchCount, type FlowSourceHandleId } from '@/lib/flow/flow-step-ports';
import type { FlowStep } from '@/types';

import { sanitizeFlowEdges, withFlowEdges } from './edges';
import type { FlowEdge } from './types';
// ---------------------------------------------------------------------------
// 线性化：图 → 引擎要的 steps 数组
// ---------------------------------------------------------------------------

class LinearizeError extends Error {}

interface BranchContext {
  readonly condId: string;
  readonly handle: 'then' | 'else';
}

interface EmitContext {
  readonly allocateId: () => string;
  readonly byId: ReadonlyMap<string, FlowStep>;
  readonly indexById: ReadonlyMap<string, number>;
  readonly out: ReadonlyMap<string, ReadonlyMap<FlowSourceHandleId, string>>;
  readonly incoming: ReadonlyMap<string, readonly string[]>;
  readonly merges: ReadonlySet<string>;
  readonly blocks: readonly BlockSpan[];
  readonly emitted: Set<string>;
  readonly active: string[];
  readonly loopStack: string[];
  readonly repeats: Map<string, { handle: 'then' | 'else'; loopId: string }>;
  /** 原数组里块头后面那一步：只作为"块结束后接着谁"的线索。 */
  readonly stepsAfterBlock: ReadonlyMap<string, string>;
}

function targetOf(ctx: EmitContext, stepId: string, handle: FlowSourceHandleId): string | null {
  return ctx.out.get(stepId)?.get(handle) ?? null;
}

/** 清掉"接线用的临时参数"：显式连线之后 `_pendingLink` / `_in` 由图重新决定。 */
function cleanStep(step: FlowStep): FlowStep {
  const params = { ...step.params };
  delete params._pendingLink;
  delete params._in;
  delete params._loopRepeat;
  delete params._loopRepeatLoop;
  return { ...step, params };
}

function stepLabel(step: FlowStep): string {
  return step.type;
}

function commitMark(ctx: EmitContext, step: FlowStep): FlowStep {
  ctx.emitted.add(step.id);
  return cleanStep(step);
}

/** 块标记（否则 / 条件结束 / 循环结束）：优先复用数组里原来那个 id，避免无谓地换 id。 */
function takeMark(
  ctx: EmitContext,
  head: FlowStep,
  kind: 'else' | 'condend' | 'loopend',
  block: BlockSpan | undefined,
): FlowStep {
  const existingId = kind === 'else' ? block?.elseId : block?.endId;
  const existing = existingId ? ctx.byId.get(existingId) : undefined;
  if (existing && existing.type === kind) {
    return commitMark(ctx, existing);
  }
  const fresh: FlowStep = {
    id: ctx.allocateId(),
    type: kind,
    ...(kind === 'else' ? {} : { params: { back: head.id } }),
  };
  ctx.emitted.add(fresh.id);
  return fresh;
}

/** 原数组里这个块后面的那一步：只作为"块结束后接着谁"的线索，不画线。 */
function afterStepOfBlock(ctx: EmitContext, block: BlockSpan | undefined): string | null {
  return block ? (ctx.stepsAfterBlock.get(block.headId) ?? null) : null;
}

function emitChain(
  ctx: EmitContext,
  startId: string,
  stopIds: ReadonlySet<string>,
  branch: BranchContext | null,
): { steps: FlowStep[]; stopId: string | null } {
  const produced: FlowStep[] = [];
  let current: string | null = startId;
  while (current) {
    const id = current;
    if (ctx.loopStack.includes(id)) {
      if (branch) {
        // 条件某一支的末尾接回循环头 = 这一支走完再循环一次（引擎用 _loopRepeat 表达）
        ctx.repeats.set(branch.condId, { handle: branch.handle, loopId: id });
        return { steps: produced, stopId: null };
      }
      if (id !== ctx.loopStack.at(-1)) {
        throw new LinearizeError('内层循环体不能直接接回外层循环');
      }
      // 循环体末尾接回自己的循环头 = 循环正常的回线
      return { steps: produced, stopId: id };
    }
    if (stopIds.has(id)) {
      return { steps: produced, stopId: id };
    }
    const step = ctx.byId.get(id);
    if (!step) {
      return { steps: produced, stopId: null };
    }
    if (ctx.active.includes(id)) {
      throw new LinearizeError(`模块连成了环（${stepLabel(step)}）`);
    }
    if (ctx.emitted.has(id)) {
      throw new LinearizeError('一个模块被两条线同时接上：只有「条件 / 循环」结束后的下一步可以两路汇合');
    }
    const piece = emitStep(ctx, step);
    produced.push(...piece.steps);
    current = piece.afterId;
  }
  return { steps: produced, stopId: null };
}

function emitStep(ctx: EmitContext, step: FlowStep): { steps: FlowStep[]; afterId: string | null } {
  ctx.active.push(step.id);
  ctx.emitted.add(step.id);
  try {
    if (step.type === 'cond') {
      return emitCond(ctx, step);
    }
    if (step.type === 'loop') {
      return emitLoop(ctx, step);
    }
    if (step.type === 'parallel') return emitParallel(ctx, step);
    const afterId = step.type === 'end' || step.type === 'loopbreak' ? null : targetOf(ctx, step.id, 'out');
    return { steps: [cleanStep(step)], afterId };
  } finally {
    ctx.active.pop();
  }
}

/** 两条（或多条）支流停在不同地方 = 画布表达的先后顺序不唯一，不支持。 */
function pickAfter(id: string | null, other: string | null): string | null {
  if (id && other && id !== other) {
    throw new LinearizeError('两条分支接到了不同的下一步：先让它们接到同一个步骤上');
  }
  return id ?? other;
}

function startBranchChain(
  ctx: EmitContext,
  startId: string | null,
  stopIds: ReadonlySet<string>,
  branch: BranchContext,
): { steps: FlowStep[]; stopId: string | null } {
  if (!startId) {
    return { steps: [], stopId: null };
  }
  // 这一支直接接回循环头 = 这条支走完再循环一次（支是空的也算）
  if (ctx.loopStack.includes(startId)) {
    if (startId !== ctx.loopStack.at(-1)) {
      throw new LinearizeError('内层循环体不能直接接回外层循环');
    }
    ctx.repeats.set(branch.condId, { handle: branch.handle, loopId: startId });
    return { steps: [], stopId: null };
  }
  // 一上来就是汇合点 / 块后那一步：这一支是空的，只是画了一条通向块后的线
  if (stopIds.has(startId) || ctx.merges.has(startId)) {
    return { steps: [], stopId: startId };
  }
  return emitChain(ctx, startId, stopIds, branch);
}

function emitCond(ctx: EmitContext, cond: FlowStep): { steps: FlowStep[]; afterId: string | null } {
  const block = ctx.blocks.find((item) => item.kind === 'cond' && item.headId === cond.id);
  // 数组里紧跟在块后的那一步只是"顺序残留"，不是结构；它要是正好是某一支的入口，
  // 就更不能当成汇合点，否则两支会被判成"接到了不同的下一步"。
  const guess = afterStepOfBlock(ctx, block);
  const hint =
    guess === targetOf(ctx, cond.id, 'then') || guess === targetOf(ctx, cond.id, 'else') ? null : guess;
  const stopIds = new Set<string>(ctx.merges);
  if (hint) {
    stopIds.add(hint);
  }
  const thenChain = startBranchChain(ctx, targetOf(ctx, cond.id, 'then'), stopIds, {
    condId: cond.id,
    handle: 'then',
  });
  const elseChain = startBranchChain(ctx, targetOf(ctx, cond.id, 'else'), stopIds, {
    condId: cond.id,
    handle: 'else',
  });
  const afterInBranch = pickAfter(thenChain.stopId, elseChain.stopId);
  // 只认图上真实存在的回线：删掉回线就真的不再循环（参数不自己作主）
  const repeat = ctx.repeats.get(cond.id) ?? null;
  const repeatHandle = repeat?.handle ?? null;
  const repeatLoopId = repeat?.loopId ?? null;
  const condStep: FlowStep = (() => {
    const base = cleanStep(cond);
    if (!repeatHandle) {
      return base;
    }
    return {
      ...base,
      params: {
        ...base.params,
        _loopRepeat: repeatHandle,
        ...(repeatLoopId ? { _loopRepeatLoop: repeatLoopId } : {}),
      },
    };
  })();
  const needElseMark = elseChain.steps.length > 0 || Boolean(block?.elseId);
  const steps: FlowStep[] = [condStep, ...thenChain.steps];
  if (needElseMark) {
    steps.push(takeMark(ctx, cond, 'else', block));
  }
  steps.push(...elseChain.steps, takeMark(ctx, cond, 'condend', block));
  // 显式连线模型：块后面接谁只看真实出线，不靠"数组里它正好排在后面"
  return { steps, afterId: afterInBranch };
}

function emitParallel(ctx: EmitContext, head: FlowStep): { steps: FlowStep[]; afterId: string | null } {
  const block = ctx.blocks.find((item) => item.kind === 'parallel' && item.headId === head.id);
  const after = targetOf(ctx, head.id, 'out');
  const stops = new Set<string>();
  if (after) stops.add(after);
  const produced: FlowStep[] = [cleanStep(head)];
  for (let n = 1; n <= parallelBranchCount(head); n++) {
    const existing = block?.branches?.find((branch) => branch.branch === n);
    const mark = existing ? ctx.byId.get(existing.markerId) : undefined;
    produced.push(
      mark
        ? commitMark(ctx, mark)
        : { id: ctx.allocateId(), type: 'parallelbranch', params: { parallel: head.id, branch: n } },
    );
    const start = targetOf(ctx, head.id, `branch${n}` as FlowSourceHandleId);
    if (start && start !== after) {
      const chain = emitChain(ctx, start, stops, null);
      if (chain.stopId && chain.stopId !== after)
        throw new LinearizeError('并行分支只能在并行模块的下一步汇合');
      produced.push(...chain.steps);
    }
  }
  const end = block ? ctx.byId.get(block.endId) : undefined;
  produced.push(
    end ? commitMark(ctx, end) : { id: ctx.allocateId(), type: 'parallelend', params: { parallel: head.id } },
  );
  return { steps: produced, afterId: after };
}

function emitLoop(ctx: EmitContext, loop: FlowStep): { steps: FlowStep[]; afterId: string | null } {
  const block = ctx.blocks.find((item) => item.kind === 'loop' && item.headId === loop.id);
  const bodyStart = targetOf(ctx, loop.id, 'body');
  const afterStart = targetOf(ctx, loop.id, 'out');
  const guess = afterStepOfBlock(ctx, block);
  const hint = guess === bodyStart || guess === afterStart ? null : guess;
  // 循环体只停在「循环结束后的下一步」和循环体**外**的汇合点；
  // 循环体里的条件两支本来就允许汇合到同一步，把内部的汇合点当停止线会把正常的循环体
  // 判成「接进别处的汇合点」。
  const bodyStops = new Set<string>();
  for (const mergeId of ctx.merges) {
    const mergeIndex = ctx.indexById.get(mergeId);
    const insideBody =
      block !== undefined &&
      mergeIndex !== undefined &&
      mergeIndex > block.headIndex &&
      mergeIndex < block.endIndex;
    if (!insideBody) {
      bodyStops.add(mergeId);
    }
  }
  if (afterStart) {
    bodyStops.add(afterStart);
  }
  ctx.loopStack.push(loop.id);
  let body: { steps: FlowStep[]; stopId: string | null };
  try {
    body = bodyStart ? emitChain(ctx, bodyStart, bodyStops, null) : { steps: [], stopId: null };
  } finally {
    ctx.loopStack.pop();
  }
  if (body.stopId && body.stopId !== loop.id && body.stopId !== afterStart && body.stopId !== hint) {
    throw new LinearizeError('循环体不能接进别处的汇合点');
  }
  const steps: FlowStep[] = [cleanStep(loop), ...body.steps, takeMark(ctx, loop, 'loopend', block)];
  return { steps, afterId: afterStart };
}

function buildOutMap(
  steps: readonly FlowStep[],
  edges: readonly FlowEdge[],
): Map<string, Map<FlowSourceHandleId, string>> {
  const byId = new Map(steps.map((step) => [step.id, step]));
  const out = new Map<string, Map<FlowSourceHandleId, string>>();
  for (const edge of sanitizeFlowEdges(steps, edges)) {
    if (!byId.has(edge.source)) {
      continue;
    }
    let handles = out.get(edge.source);
    if (!handles) {
      handles = new Map();
      out.set(edge.source, handles);
    }
    handles.set(edge.sourceHandle, edge.target);
  }
  return out;
}

/** 图 → 线性 steps。接不了就返回中文原因（调用方原样提示，steps 保持不变）。 */
export function linearizeFlow(steps: readonly FlowStep[], edges: readonly FlowEdge[]): StructureResult {
  if (steps.length === 0) {
    return structureOk([]);
  }
  const trigger = steps[0]!;
  if (!isTriggerType(trigger.type)) {
    return structureFail('第一步必须是触发器（手动 / 定时 / 每隔一段）');
  }
  try {
    const out = buildOutMap(steps, edges);
    // 「接回循环开头」的线：从循环体里的模块连回循环头 = 循环自己的回线，不是环
    const loopReturn = new Set<string>();
    for (const step of steps) {
      if (step.type !== 'loop') {
        continue;
      }
      const body = out.get(step.id)?.get('body');
      if (!body) {
        continue;
      }
      const inBody = new Set<string>();
      const stack = [body];
      while (stack.length > 0) {
        const id = stack.pop()!;
        if (id === step.id || inBody.has(id)) {
          continue;
        }
        inBody.add(id);
        for (const next of out.get(id)?.values() ?? []) {
          stack.push(next);
        }
      }
      for (const [source, handles] of out) {
        for (const target of handles.values()) {
          if (target === step.id && inBody.has(source)) {
            loopReturn.add(`${source}>${step.id}`);
          }
        }
      }
    }
    const isLoopReturn = (source: string, target: string): boolean => loopReturn.has(`${source}>${target}`);
    const incoming = new Map<string, string[]>();
    for (const [source, handles] of out) {
      for (const target of handles.values()) {
        // 回线不算"另一条入线"，否则循环头会被当成汇合点
        if (isLoopReturn(source, target)) {
          continue;
        }
        const list = incoming.get(target) ?? [];
        list.push(source);
        incoming.set(target, list);
      }
    }
    // 环：除了接回循环头的回线，任何"往回连"都会形成死循环
    const state = new Map<string, 'in' | 'done'>();
    const byId = new Map(steps.map((step) => [step.id, step]));
    const walk = (id: string): string | null => {
      const mark = state.get(id);
      if (mark === 'in') {
        return `模块连成了环（${byId.get(id)?.type ?? '模块'}）：把线接回前面的模块会形成死循环`;
      }
      if (mark === 'done') {
        return null;
      }
      state.set(id, 'in');
      for (const target of out.get(id)?.values() ?? []) {
        if (isLoopReturn(id, target)) {
          continue;
        }
        const problem = walk(target);
        if (problem) {
          return problem;
        }
      }
      state.set(id, 'done');
      return null;
    };
    for (const step of steps) {
      const problem = walk(step.id);
      if (problem) {
        return structureFail(problem);
      }
    }
    const merges = new Set<string>();
    for (const [target, sources] of incoming) {
      if (new Set(sources).size >= 2) {
        merges.add(target);
      }
    }
    const afterByHead = new Map<string, string>();
    const blocks = parseBlocks(steps);
    for (const block of blocks) {
      const next = steps[block.endIndex + 1];
      if (next && !isBlockMark(next.type)) {
        afterByHead.set(block.headId, next.id);
      }
    }
    const ctx: EmitContext = {
      allocateId: createStepIdFactory(steps),
      byId: new Map(steps.map((step) => [step.id, step])),
      indexById: new Map(steps.map((step, index) => [step.id, index])),
      out,
      incoming,
      merges,
      blocks,
      emitted: new Set<string>(),
      active: [],
      loopStack: [],
      repeats: new Map(),
      stepsAfterBlock: afterByHead,
    };
    const main = emitChain(ctx, trigger.id, new Set<string>(), null);
    // 块标记即便没被复用也要算"已经排掉"，不能当成失联模块堆到末尾
    for (const block of blocks) {
      if (ctx.emitted.has(block.headId)) {
        if (block.elseId) {
          ctx.emitted.add(block.elseId);
        }
        ctx.emitted.add(block.endId);
        for (const branch of block.branches ?? []) ctx.emitted.add(branch.markerId);
      }
    }
    const ordered = [...main.steps];
    // 没接进主链的模块堆到末尾。块头（条件 / 循环）要按块展开，否则「循环体」会散在
    // 循环结束标记后面：画布上看着没接进去，接回循环头的线也会被判定成「不在循环体里」。
    let firstTail = true;
    const appendTail = (piece: readonly FlowStep[]): void => {
      if (piece.length === 0) {
        return;
      }
      const [head, ...rest] = piece as [FlowStep, ...FlowStep[]];
      ordered.push(firstTail ? withFlowPendingLink(head) : head, ...rest);
      firstTail = false;
    };
    for (const step of steps) {
      if (ctx.emitted.has(step.id)) {
        continue;
      }
      if (step.type === 'cond' || step.type === 'loop' || step.type === 'parallel') {
        try {
          appendTail(emitStep(ctx, step).steps);
          continue;
        } catch {
          // 展开不了（比如循环体还被别处占着）就按普通模块堆到末尾
        }
      }
      if (ctx.emitted.has(step.id)) {
        continue;
      }
      appendTail([cleanStep(step)]);
    }
    const problem = validateFlowSteps(ordered);
    if (problem) {
      return structureFail(problem);
    }
    return structureOk(withFlowEdges(ordered, edges));
  } catch (error) {
    if (error instanceof LinearizeError) {
      return structureFail(error.message);
    }
    throw error;
  }
}

