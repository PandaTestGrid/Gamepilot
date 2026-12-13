/**
 * 中间编辑器区的 AI 识别文档（代替原来的全屏 AI 识别弹窗）。
 *
 * 文档式标签：`aiEditorTabs` 是开着的全部文档，`aiEditor` 是当前那一份（没有就是 null），
 * `aiEditorActive` 表示它是不是当前选中的文档。
 * 切到工作流标签只是取消选中（文档不卸载、未保存内容不丢），关标签才真的关掉。
 *
 * 一份文档 = 设备 + 工作流 + 识别器（label=null 表示新建）。识别器属于某个工作流的
 * 清单（workflow.json），所以不同工作流的「新建」是两份文档，各自的样本和类别互不串。
 *
 * 与 store 解耦：由 ui.store 以 `createAiEditorActions(set, get)` 组装。
 */
import type { AiEditorTarget } from './types';
import type { UIGet, UISet, UiState } from './types';

/** 同一份文档的判定：新建（label=null）也是一份独立文档。 */
export function sameAiEditor(a: AiEditorTarget | null, b: AiEditorTarget | null): boolean {
  return (
    a !== null &&
    b !== null &&
    a.deviceId === b.deviceId &&
    a.root === b.root &&
    (a.label ?? '') === (b.label ?? '')
  );
}

/** 一份文档的稳定 key（标签条 / 渲染槽位都用它）。 */
export function aiEditorKey(target: AiEditorTarget): string {
  return `${target.deviceId}\u0000${target.root}\u0000${target.label ?? 'new'}`;
}

export function createAiEditorActions(
  set: UISet,
  _get: UIGet,
): Pick<
  UiState,
  | 'aiEditor'
  | 'aiEditorTabs'
  | 'aiEditorActive'
  | 'openAiEditor'
  | 'activateAiEditor'
  | 'activateWorkflowDocument'
  | 'closeAiEditor'
> {
  return {
    aiEditor: null,
    aiEditorTabs: [],
    aiEditorActive: false,
    openAiEditor: (deviceId, label, root) =>
      set((state) => {
        const target: AiEditorTarget = { deviceId, label, root };
        const exists = state.aiEditorTabs.some((item) => sameAiEditor(item, target));
        return {
          aiEditorTabs: exists ? state.aiEditorTabs : [...state.aiEditorTabs, target],
          aiEditor: target,
          aiEditorActive: true,
        };
      }),
    activateAiEditor: (target) =>
      set((state) => {
        const next = target ?? state.aiEditor;
        if (next === null) return {};
        const exists = state.aiEditorTabs.some((item) => sameAiEditor(item, next));
        return {
          aiEditorTabs: exists ? state.aiEditorTabs : [...state.aiEditorTabs, next],
          aiEditor: next,
          aiEditorActive: true,
        };
      }),
    activateWorkflowDocument: () => set({ aiEditorActive: false }),
    closeAiEditor: (target) =>
      set((state) => {
        const closing = target ?? state.aiEditor;
        if (closing === null) return {};
        const tabs = state.aiEditorTabs.filter((item) => !sameAiEditor(item, closing));
        // 关掉的不是当前那份：只把它从标签条里摘掉，当前文档不动
        if (!sameAiEditor(state.aiEditor, closing)) return { aiEditorTabs: tabs };
        // 关的是当前那份：接着显示它前面的一份（没有就用第一份），全都关掉才真正收起来
        const index = state.aiEditorTabs.findIndex((item) => sameAiEditor(item, closing));
        const next = tabs[Math.max(0, index - 1)] ?? tabs[0] ?? null;
        return { aiEditorTabs: tabs, aiEditor: next, aiEditorActive: next !== null && state.aiEditorActive };
      }),
  };
}
