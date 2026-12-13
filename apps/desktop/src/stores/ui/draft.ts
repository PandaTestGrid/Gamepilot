/**
 * 录制草稿：进入/更新/取消/确认（确认时把识别器 + 节点 + 边一次写入当前工作流）。
 *
 * 与 store 解耦：由 ui.store 以 \createDraftActions(set, get)\ 组装。
 */
import { recordingTimeLabel } from '@/lib/recognizer/recording-label';
import { useDeviceStore } from '@/stores/device.store';
import { useEventStore } from '@/stores/event.store';
import { SCRIPT_SCOPE, useGraphStore } from '@/stores/graph.store';
import { recordWithSession } from '@/stores/session/access';

import { currentWorkflowRoot, noWorkflowHint, NO_WORKFLOW_HINT, sessionReady } from './context';
import type { UIGet, UISet, UiState } from './types';

const DEFAULT_THRESHOLD = 0.82;
/** OCR 的默认置信度阈值：文字识别的分数整体偏低，0.82 会几乎永远不命中 */
const OCR_DEFAULT_THRESHOLD = 0.6;

export function createDraftActions(
  set: UISet,
  get: UIGet,
): Pick<UiState, 'setPickSize' | 'beginDraft' | 'updateDraft' | 'cancelDraft' | 'commitDraft'> {
  return {
  setPickSize: (size) => {
    const clamped = Math.min(320, Math.max(32, Math.round(size)));
    set((state) => {
      const draft = state.draft;
      const resolution = draft?.resolution;
      if (draft?.mode === 'pick' && draft.pickCenter && resolution) {
        const [screenW, screenH] = resolution;
        if (screenW > 0 && screenH > 0) {
          // 像素正方形：宽高都取 clamped 像素，再各自归一化（竖屏不会变成细长条）
          const w = clamped / screenW;
          const h = clamped / screenH;
          const [cx, cy] = draft.pickCenter;
          const x = Math.min(Math.max(0, cx - w / 2), Math.max(0, 1 - w));
          const y = Math.min(Math.max(0, cy - h / 2), Math.max(0, 1 - h));
          return {
            pickSize: clamped,
            draft: { ...draft, rect: [x, y, w, h] },
          };
        }
      }
      return { pickSize: clamped };
    });
  },

  beginDraft: ({ rect, score, mode, pickCenter, resolution, label, kind, text }) => {
    const sequence = get().sequence;
    const activeId = useDeviceStore.getState().activeId;
    const script = useGraphStore.getState().graphs[SCRIPT_SCOPE];
    const flowMode = (script?.flow?.steps?.length ?? 0) > 0;
    const resolvedMode = mode ?? (get().recordMode === 'pick' ? 'pick' : 'marquee');
    const resolvedKind = kind ?? get().recordKind;
    const resolvedLabel = label?.trim() || recordingTimeLabel((script?.recognizers ?? []).map((item) => item.label));
    set({
      sequence: sequence + 1,
      draft: {
        // 草稿跟着**当前**设备走：之后用户在多开网格里切到别的格子，
        // 确认时也仍然写进这一台的状态图（见 RecordDraft.deviceId 注释）
        deviceId: activeId || undefined,
        mode: resolvedMode,
        kind: resolvedKind,
        pickCenter,
        resolution,
        rect,
        label: resolvedLabel,
        threshold: resolvedKind === 'ocr' ? OCR_DEFAULT_THRESHOLD : DEFAULT_THRESHOLD,
        score,
        // 默认原区域（与老行为一致）：目标位置不固定的按钮，录制时手动勾「全屏查找」
        search: 'region',
        ...(resolvedKind === 'ocr' ? { text: text ?? '', ocrMode: 'contains' as const } : {}),
        asEnter: !flowMode,
        asActionTarget: !flowMode,
        targetMode: 'new',
        targetNodeId: null,
        newNodeName: label || '新界面',
        /*
         * 这个 id 只在界面里用（草稿上的占位/临时素材名），**不是**最终节点 id：
         * 序号每次开会话从 1 重数，落库时会撞上老界面，所以「新建」走
         * `allocateNodeId`，由引擎分配真实 id（见 session.store.record）。
         */
        newNodeId: `node_${sequence}`,
      },
    });
  },

  updateDraft: (patch) => set((state) => (state.draft ? { draft: { ...state.draft, ...patch } } : state)),

  cancelDraft: () => set({ draft: null }),

  commitDraft: () => {
    const { draft } = get();
    // 落盘目标是**草稿自己的设备**（录制时记下的那台），不是"现在界面看的那台"：
    // 多开时框完再点别的格子看一眼是常规操作，用 activeId 就会写错图
    const deviceId = draft?.deviceId || useDeviceStore.getState().activeId;
    if (!draft || !deviceId) {
      return;
    }
    // 录制需要真实画面：没连设备就明确告诉用户，而不是偷偷改本地假数据
    if (!sessionReady(deviceId)) {
      useEventStore.getState().append(deviceId, 'error', {
        message: '录制需要先连接设备：画面栏的「连接设备」（或设备标签条那一行的 ＋）→ 选一台 → 连接',
      });
      return;
    }
    // 兜底：录制中途把当前工作流切成「(无)」（草稿留着，建完工作流直接点确定）
    if (!currentWorkflowRoot()) {
      noWorkflowHint();
      useEventStore.getState().append(deviceId, 'error', { message: NO_WORKFLOW_HINT });
      return;
    }
    void recordWithSession(deviceId, draft);
    set({ draft: null });
  },

  };
}
