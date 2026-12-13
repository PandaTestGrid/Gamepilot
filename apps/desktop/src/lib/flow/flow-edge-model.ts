/**
 * 画布连线的真源（barrel；实现拆在 \lib/flow/edge/\）。
 *
 * 每条线都存在源步骤的 \params._out\ 里（\'<出口>><目标 id>'\），画布只画这里存在的线：
 * 连一条加一条，删一条就断，不再按数组顺序补线，也不搬节点。
 *
 *   - \dge/types.ts\      FlowEdge + \_out\ 参数名
 *   - \dge/edges.ts\      读/写 \_out\ + 入线查询
 *   - \dge/legacy.ts\     老文件按数组推导的兼容线（迁移时用一次）
 *   - \dge/linearize.ts\  图 → 引擎要的线性 steps
 *   - \dge/mutations.ts\  连线 / 断线 / 插入的写操作
 */
export type { StructureResult } from '@/lib/flow/flow-structure-core';
export type { FlowEdge } from './edge/types';
export { flowEdges, flowIncomingEdges, hasExplicitFlowEdges, withFlowEdges } from './edge/edges';
export { legacyFlowEdges } from './edge/legacy';
export { linearizeFlow } from './edge/linearize';
export { connectFlowSteps, disconnectFlowSteps, insertStepBeforeFlowStep } from './edge/mutations';
