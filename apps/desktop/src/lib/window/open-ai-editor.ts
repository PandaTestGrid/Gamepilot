/**
 * 默认在中间栏打开 AI 识别器文档。独立窗口是次级操作，由编辑器内的按钮显式打开。
 *
 * 文档绑定到「当前工作流」：同一个识别器名在二分测试和战斗里是两份不同的识别器，
 * 所以 open 的时候要把 root 一起带上，否则两个工作流的样本会挤进同一个编辑框。
 */
import { useSessionStore } from '@/stores/session.store';
import { useUiStore } from '@/stores/ui.store';

export function openAiRecognizerEditor(deviceId: string, label: string | null): void {
  const root = useSessionStore.getState().currentWorkflow?.root ?? '';
  useUiStore.getState().openAiEditor(deviceId, label, root);
}
