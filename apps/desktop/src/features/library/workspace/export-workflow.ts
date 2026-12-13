/**
 * 导出工作流：系统保存对话框选 .zip 路径 → 引擎把**整个工作流目录**打包（含 templates/）
 * → 成功 toast 显示完整路径 + 「打开所在文件夹」。
 *
 * 为什么不再是导出一份 graph JSON：模板图、训练标注都在工作流目录里，只发内存里的图
 * 会让别人拿到一个没有模板的"空壳"。zip 才是可还原的备份。
 */
import { workflowExport } from '@/lib/rpc';
import { pickSavePath, revealPath } from '@/lib/window/native-export';
import {
  describeError,
  notifyTransferError,
  notifyTransferSuccess,
} from '@/features/library/workspace/transfer-toast';

/** `斗技` → `斗技.zip`（已经是 .zip 就不重复加）。 */
export function workflowZipName(name: string): string {
  const trimmed = name.trim() || '工作流';
  return trimmed.toLowerCase().endsWith('.zip') ? trimmed : `${trimmed}.zip`;
}

export async function exportWorkflowArchive(name: string, root: string): Promise<void> {
  const picked = await pickSavePath({
    suggestedName: workflowZipName(name),
    title: '导出工作流压缩包',
    extensions: ['zip'],
  });
  if (picked.kind === 'cancelled') {
    return;
  }
  if (picked.kind === 'unavailable') {
    notifyTransferError(`导出失败：${picked.reason}`);
    return;
  }
  try {
    const result = await workflowExport(root, picked.path);
    notifyTransferSuccess(`已导出到 ${result.target}`, [
      { label: '打开所在文件夹', onClick: () => void revealPath(result.target) },
    ]);
  } catch (error) {
    notifyTransferError(`导出失败：${describeError(error)}`);
  }
}
