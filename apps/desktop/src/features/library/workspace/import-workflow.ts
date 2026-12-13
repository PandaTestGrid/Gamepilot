/**
 * 导入工作流压缩包：系统选文件对话框拿 .zip 路径 → 引擎解压成当前工作区里的新工作流
 * → 切过去并刷新列表。
 *
 * 和导出一一对应：压缩包里带的是整个工作流目录（清单 + 内容 + `templates/`），
 * 所以导入回来模板不丢；重名时引擎自动加「-导入」后缀，不覆盖已有工作流。
 */
import { baseName } from '@/lib/workflow/workspace-tree';
import { workflowImport } from '@/lib/rpc';
import { pickFileResult } from '@/lib/window/native-dialog';
import { revealPath } from '@/lib/window/native-export';
import {
  describeError,
  notifyTransferError,
  notifyTransferSuccess,
} from '@/features/library/workspace/transfer-toast';
import { useLibraryStore } from '@/stores/library.store';
import { useSessionStore } from '@/stores/session.store';

export async function importWorkflowArchive(): Promise<void> {
  const picked = await pickFileResult('导入工作流压缩包（.zip）', ['zip']);
  if (picked.kind === 'cancelled') {
    return;
  }
  if (picked.kind === 'unavailable') {
    notifyTransferError(`导入失败：${picked.reason}`);
    return;
  }
  try {
    const result = await workflowImport(picked.path);
    await useLibraryStore.getState().refresh();
    await useSessionStore.getState().switchWorkflow(result.created);
    notifyTransferSuccess(`已导入「${baseName(result.created)}」`, [
      { label: '打开所在文件夹', onClick: () => void revealPath(result.created) },
    ]);
  } catch (error) {
    notifyTransferError(`导入失败：${describeError(error)}`);
  }
}
