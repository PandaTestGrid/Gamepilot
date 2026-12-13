/**
 * 导入工作流压缩包：选 .zip → 引擎解压成当前工作区里的新工作流 → 刷新列表并切过去；
 * 取消不提示；对话框不可用 / 引擎解压失败都报错误 toast。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  pickFileResult: vi.fn(),
  revealPath: vi.fn(),
  workflowImport: vi.fn(),
  refresh: vi.fn(),
  switchWorkflow: vi.fn(),
}));

vi.mock('@/lib/window/native-dialog', () => ({
  pickFileResult: hoisted.pickFileResult,
}));

vi.mock('@/lib/window/native-export', () => ({
  revealPath: hoisted.revealPath,
}));

vi.mock('@/lib/rpc', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/lib/rpc');
  return { ...actual, workflowImport: hoisted.workflowImport };
});

import { importWorkflowArchive } from '@/features/library/workspace/import-workflow';
import { useLibraryStore } from '@/stores/library.store';
import { useSessionStore } from '@/stores/session.store';
import { useToastStore } from '@/stores/toast.store';

beforeEach(() => {
  vi.useFakeTimers();
  useToastStore.setState({ toasts: [] });
  useLibraryStore.setState({ refresh: hoisted.refresh });
  useSessionStore.setState({ switchWorkflow: hoisted.switchWorkflow } as never);
  hoisted.pickFileResult.mockReset();
  hoisted.revealPath.mockReset();
  hoisted.workflowImport.mockReset();
  hoisted.refresh.mockReset();
  hoisted.switchWorkflow.mockReset();
  hoisted.refresh.mockResolvedValue(undefined);
  hoisted.switchWorkflow.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('importWorkflowArchive', () => {
  it('选好 zip 后导入成新工作流、刷新列表并切过去，toast 显示名字', async () => {
    hoisted.pickFileResult.mockResolvedValue({ kind: 'picked', path: 'D:\\下载\\魂土1.zip' });
    hoisted.workflowImport.mockResolvedValue({
      created: 'S:\\work\\魂土1-导入',
      current: 'S:\\work\\魂土1-导入',
      items: [],
    });
    hoisted.revealPath.mockResolvedValue(true);

    await importWorkflowArchive();

    expect(hoisted.pickFileResult).toHaveBeenCalledWith(
      expect.stringContaining('导入'),
      ['zip'],
    );
    expect(hoisted.workflowImport).toHaveBeenCalledWith('D:\\下载\\魂土1.zip');
    expect(hoisted.refresh).toHaveBeenCalledTimes(1);
    expect(hoisted.switchWorkflow).toHaveBeenCalledWith('S:\\work\\魂土1-导入');

    const [toast] = useToastStore.getState().toasts;
    expect(toast?.tone).toBe('success');
    expect(toast?.message).toBe('已导入「魂土1-导入」');
    expect(toast?.actions?.[0]?.label).toBe('打开所在文件夹');

    toast?.actions?.[0]?.onClick();
    expect(hoisted.revealPath).toHaveBeenCalledWith('S:\\work\\魂土1-导入');
  });

  it('用户取消选择：不导入、不弹提示', async () => {
    hoisted.pickFileResult.mockResolvedValue({ kind: 'cancelled' });

    await importWorkflowArchive();

    expect(hoisted.workflowImport).not.toHaveBeenCalled();
    expect(useToastStore.getState().toasts).toHaveLength(0);
  });

  it('拿不到文件选择器：错误 toast 带原因', async () => {
    hoisted.pickFileResult.mockResolvedValue({ kind: 'unavailable', reason: '没有 Tauri' });

    await importWorkflowArchive();

    expect(hoisted.workflowImport).not.toHaveBeenCalled();
    const [toast] = useToastStore.getState().toasts;
    expect(toast?.tone).toBe('error');
    expect(toast?.message).toContain('导入失败');
  });

  it('引擎解压失败：错误 toast，不刷新列表、不切工作流', async () => {
    hoisted.pickFileResult.mockResolvedValue({ kind: 'picked', path: 'D:\\下载\\坏的.zip' });
    hoisted.workflowImport.mockRejectedValue(new Error('压缩包里没有工作流'));

    await importWorkflowArchive();

    expect(hoisted.refresh).not.toHaveBeenCalled();
    expect(hoisted.switchWorkflow).not.toHaveBeenCalled();
    const [toast] = useToastStore.getState().toasts;
    expect(toast?.tone).toBe('error');
    expect(toast?.message).toBe('导入失败：压缩包里没有工作流');
  });
});
