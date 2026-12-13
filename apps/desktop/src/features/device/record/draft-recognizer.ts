/**
 * 识别器草稿的共享状态与派生值。
 *
 * 「图像模板」（RecordOverlay）和「文字识别」（OcrRecognizerDialog）是两种识别器，
 * 但录制草稿是**同一笔框选**：draft / pickSize 都在 ui.store 里，名称建议、点选范围、
 * 读写与提交/取消的规则也完全一样。这里只收这部分；两个对话框各自保留专属字段
 * （Record 的 OCR 按钮与进度，Ocr 的「要识别的文字」），不合并成「万能表单 + 布尔开关」。
 */
import { useEffect } from 'react';

import { recordingTimeLabel } from '@/lib/recognizer/recording-label';

import { graphForDevice, useGraphStore } from '@/stores/graph.store';
import { useUiStore } from '@/stores/ui.store';
import type { GraphData, RecordDraft } from '@/types';

/** 步骤链工作流（有 `flow.steps`）只注册识别器，不再挂 enter / 动作目标 / 归属节点。 */
export function isFlowWorkflow(graph: GraphData | undefined): boolean {
  return (graph?.flow?.steps?.length ?? 0) > 0;
}

/** 点选范围的预设边长（设备像素，和点选滑块的 32~320 对齐）。 */
export const PICK_SIZE_PRESETS = [
  { label: '64', value: 64 },
  { label: '96', value: 96 },
  { label: '120', value: 120 },
  { label: '160', value: 160 },
  { label: '200', value: 200 },
] as const;

export interface DraftRecognizer {
  draft: RecordDraft;
  graph: GraphData | undefined;
  flowMode: boolean;
  isPick: boolean;
  pickSize: number;
  draftPickPx: number;
  updateDraft: (patch: Partial<RecordDraft>) => void;
  setPickSize: (px: number) => void;
  commitDraft: () => void;
  cancelDraft: () => void;
}

/**
 * 读当前草稿；没有草稿返回 `null`（调用方先判空再渲染，保持原来的 early return）。
 *
 * `pickByRecordMode`：RecordOverlay 的 `isPick` 在草稿缺 `mode` 时会回退到
 * 「录制工具当前是不是点选」，OCR 表单只看 `draft.mode` —— 保留两边原有判定。
 */
export function useDraftRecognizer(
  deviceId: string,
  options: { pickByRecordMode?: boolean } = {},
): DraftRecognizer | null {
  const { pickByRecordMode = false } = options;
  const draft = useUiStore((state) => state.draft);
  const recordMode = useUiStore((state) => state.recordMode);
  const pickSize = useUiStore((state) => state.pickSize);
  const setPickSize = useUiStore((state) => state.setPickSize);
  const updateDraft = useUiStore((state) => state.updateDraft);
  const commitDraft = useUiStore((state) => state.commitDraft);
  const cancelDraft = useUiStore((state) => state.cancelDraft);
  const graph = useGraphStore((state) => graphForDevice(state, deviceId));
  const flowMode = isFlowWorkflow(graph);

  const isPick =
    (draft?.mode ?? (pickByRecordMode && recordMode === 'pick' ? 'pick' : 'marquee')) === 'pick';

  // 常规入口在 beginDraft 时生成时间名；兼容其它入口直接传入的空名称草稿。
  useEffect(() => {
    if (draft && !draft.label) {
      updateDraft({ label: recordingTimeLabel((graph?.recognizers ?? []).map((item) => item.label)) });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!draft) {
    return null;
  }

  // 以草稿实际 rect 为准：拖四角缩放后滑块/标题要跟着走，不能只看全局 pickSize。
  const draftPickPx =
    isPick && draft.resolution
      ? Math.max(
          32,
          Math.min(
            320,
            Math.round((draft.rect[2] * draft.resolution[0] + draft.rect[3] * draft.resolution[1]) / 2),
          ),
        )
      : pickSize;

  return {
    draft,
    graph,
    flowMode,
    isPick,
    pickSize,
    draftPickPx,
    updateDraft,
    setPickSize,
    commitDraft,
    cancelDraft,
  };
}
