/**
 * 连线读写：把步骤的 \params._out\ 解析成 FlowEdge、清理失效连线、写回 \_out\、查入线。
 */
import { isBlockMark } from '@/lib/flow/flow-structure-core';
import {
  isBranchSourceHandle,
  sourcePortsForStep,
  type FlowSourceHandleId,
} from '@/lib/flow/flow-step-ports';
import type { FlowStep } from '@/types';

import { legacyFlowEdges } from './legacy';
import { FLOW_OUT_PARAM, HANDLE_ORDER, type FlowEdge } from './types';
function entriesOfStep(step: FlowStep): { handle: FlowSourceHandleId; target: string }[] {
  const raw = step.params?.[FLOW_OUT_PARAM];
  if (!Array.isArray(raw)) {
    return [];
  }
  const entries: { handle: FlowSourceHandleId; target: string }[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') {
      continue;
    }
    const at = item.indexOf('>');
    if (at <= 0) {
      continue;
    }
    const handle = item.slice(0, at);
    const target = item.slice(at + 1).trim();
    if (!target || !isBranchSourceHandle(handle)) {
      continue;
    }
    entries.push({ handle, target });
  }
  return entries;
}

/** 这张图是不是已经用显式连线存过了（完全没有 `_out` = 老文件）。 */
export function hasExplicitFlowEdges(steps: readonly FlowStep[]): boolean {
  return steps.some((step) => Array.isArray(step.params?.[FLOW_OUT_PARAM]));
}

/**
 * 整理连线：丢掉失效的、重复的、接到块标记上的，一个出口只留第一条。
 * 读和写都过这一道，保证画布、存储、线性化看到的是同一份图。
 */
export function sanitizeFlowEdges(steps: readonly FlowStep[], edges: readonly FlowEdge[]): FlowEdge[] {
  const byId = new Map(steps.map((step) => [step.id, step]));
  const usedHandles = new Set<string>();
  const result: FlowEdge[] = [];
  for (const edge of edges) {
    const source = byId.get(edge.source);
    const target = byId.get(edge.target);
    if (!source || !target || edge.source === edge.target) {
      continue;
    }
    if (isBlockMark(source.type) || isBlockMark(target.type)) {
      continue;
    }
    const handle = isBranchSourceHandle(edge.sourceHandle) ? edge.sourceHandle : 'out';
    if (!sourcePortsForStep(source).some((port) => port.id === handle)) {
      continue;
    }
    const key = `${edge.source}|${handle}`;
    if (usedHandles.has(key)) {
      continue;
    }
    usedHandles.add(key);
    result.push({ source: edge.source, sourceHandle: handle, target: edge.target });
  }
  return result;
}

/** 读出全部连线：有 `_out` 就按 `_out`；老文件退回按数组推导（和以前画得一模一样）。 */
export function flowEdges(steps: readonly FlowStep[]): FlowEdge[] {
  if (!hasExplicitFlowEdges(steps)) {
    return sanitizeFlowEdges(steps, legacyFlowEdges(steps));
  }
  const raw: FlowEdge[] = [];
  for (const step of steps) {
    for (const entry of entriesOfStep(step)) {
      raw.push({ source: step.id, sourceHandle: entry.handle, target: entry.target });
    }
  }
  return sanitizeFlowEdges(steps, raw);
}

/** 把连线写回 `_out`（每个步骤都写，没有出线就是空数组）：显式模式从此固定下来。 */
export function withFlowEdges(steps: readonly FlowStep[], edges: readonly FlowEdge[]): FlowStep[] {
  const bySource = new Map<string, Map<FlowSourceHandleId, string>>();
  for (const edge of sanitizeFlowEdges(steps, edges)) {
    let handles = bySource.get(edge.source);
    if (!handles) {
      handles = new Map();
      bySource.set(edge.source, handles);
    }
    handles.set(edge.sourceHandle, edge.target);
  }
  return steps.map((step) => {
    const handles = bySource.get(step.id);
    const entries = handles
      ? HANDLE_ORDER.filter((handle) => handles.has(handle)).map(
          (handle) => `${handle}>${handles.get(handle)!}`,
        )
      : [];
    const current = entriesOfStep(step);
    // 没写过 `_out` 的步骤一定要写上（哪怕是空数组）：否则"一条线都没有"时又会退回老推导，
    // 画布立刻自己补线回来。
    const unchanged =
      Object.prototype.hasOwnProperty.call(step.params ?? {}, FLOW_OUT_PARAM) &&
      current.length === entries.length &&
      current.every((entry, index) => `${entry.handle}>${entry.target}` === entries[index]);
    if (unchanged) {
      return step;
    }
    return { ...step, params: { ...step.params, [FLOW_OUT_PARAM]: entries } };
  });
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

