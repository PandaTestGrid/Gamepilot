/**
 * 画布连线的类型与持久化参数名（纯类型/常量，不依赖任何模块）。
 */
import type { FlowSourceHandleId } from '@/lib/flow/flow-step-ports';
/** 画布上的一条线：从哪个步骤的哪个出口，到哪个步骤。 */
export interface FlowEdge {
  readonly source: string;
  readonly sourceHandle: FlowSourceHandleId;
  readonly target: string;
}

/** 连线的持久化参数名：不要改，老文件靠有没有它来判断是否已经迁到显式连线。 */
export const FLOW_OUT_PARAM = '_out';

/** 写 `_out` 时固定按这个顺序，保证同一张图存出来的参数完全一样（幂等）。 */
export const HANDLE_ORDER: readonly FlowSourceHandleId[] = [
  'out',
  'then',
  'else',
  'body',
  'branch1',
  'branch2',
  'branch3',
  'branch4',
];

