/**
 * 会话侧对 graph store 的写入小工具：把引擎回包的工作流合并文档转成界面图并套用 live。
 *
 * 单独成文件是因为 init()（engine-events）、连接、识别器 CRUD、切工作流都要用；
 * 本模块只依赖 graph store 与纯转换函数，不依赖 session.store。
 */
import { toGraphData } from '@/lib/flow/graph-adapter';
import type { GraphPayload } from '@/lib/rpc';
import { useGraphStore } from '@/stores/graph.store';

import type { FrameState } from './types';

export function applyWorkflowGraph(
  deviceId: string,
  payload: GraphPayload,
  live?: FrameState,
  options?: { applyStructure?: boolean; renamedRecognizer?: { from: string; to: string } },
): void {
  useGraphStore.getState().setGraph(deviceId, toGraphData(deviceId, payload, live), payload, options);
}

export function renamedFrameDetections(
  frames: Readonly<Record<string, FrameState>>,
  from: string,
  to: string,
): Record<string, FrameState> {
  return Object.fromEntries(
    Object.entries(frames).map(([id, frame]) => [
      id,
      {
        ...frame,
        detections: frame.detections.map((item) => (item.label === from ? { ...item, label: to } : item)),
      },
    ]),
  );
}
