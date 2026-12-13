/**
 * 导出工作流压缩包：保存对话框选路径 → 引擎打包整个目录（含 templates/）→ 成功 toast
 * （完整路径 + 打开所在文件夹）；取消不提示；对话框不可用 / 引擎写失败都报错误 toast。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  pickSavePath: vi.fn(),
  revealPath: vi.fn(),
  workflowExport: vi.fn(),
}));

vi.mock('@/lib/window/native-export', () => ({
  pickSavePath: hoisted.pickSavePath,
  revealPath: hoisted.revealPath,
}));

vi.mock('@/lib/rpc', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/lib/rpc');
  return { ...actual, workflowExport: hoisted.workflowExport };
});

import {
  exportWorkflowArchive,
  workflowZipName,
} from '@/features/library/workspace/export-workflow';
import { useEngineStore } from '@/stores/engine.store';
import { useToastStore } from '@/stores/toast.store';

beforeEach(() => {
  vi.useFakeTimers();
  useToastStore.setState({ toasts: [] });
  hoisted.pickSavePath.mockReset();
  hoisted.revealPath.mockReset();
  hoisted.workflowExport.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('exportWorkflowArchive', () => {
  it('选好路径后让引擎打包整个工作流目录，toast 显示完整路径并可打开文件夹', async () => {
    hoisted.pickSavePath.mockResolvedValue({ kind: 'picked', path: 'D:\\导出\\魂土1.zip' });
    hoisted.workflowExport.mockResolvedValue({
      target: 'D:\\导出\\魂土1.zip',
      files: 12,
      bytes: 4096,
    });
    hoisted.revealPath.mockResolvedValue(true);

    await exportWorkflowArchive('魂土1', 'S:\\work\\魂土1');

    expect(hoisted.pickSavePath).toHaveBeenCalledWith(
      expect.objectContaining({ suggestedName: '魂土1.zip', extensions: ['zip'] }),
    );
    expect(hoisted.workflowExport).toHaveBeenCalledWith('S:\\work\\魂土1', 'D:\\导出\\魂土1.zip');

    const [toast] = useToastStore.getState().toasts;
    expect(toast?.tone).toBe('success');
    expect(toast?.message).toBe('已导出到 D:\\导出\\魂土1.zip');
    expect(toast?.actions?.[0]?.label).toBe('打开所在文件夹');

    toast?.actions?.[0]?.onClick();
    expect(hoisted.revealPath).toHaveBeenCalledWith('D:\\导出\\魂土1.zip');
  });

  it('用户取消保存：不调用引擎、不弹提示', async () => {
    hoisted.pickSavePath.mockResolvedValue({ kind: 'cancelled' });

    await exportWorkflowArchive('魂土1', 'S:\\work\\魂土1');

    expect(hoisted.workflowExport).not.toHaveBeenCalled();
    expect(useToastStore.getState().toasts).toHaveLength(0);
  });

  it('拿不到保存对话框：错误 toast 带原因，不假装导出成功', async () => {
    hoisted.pickSavePath.mockResolvedValue({ kind: 'unavailable', reason: '没有 Tauri' });

    await exportWorkflowArchive('魂土1', 'S:\\work\\魂土1');

    expect(hoisted.workflowExport).not.toHaveBeenCalled();
    const [toast] = useToastStore.getState().toasts;
    expect(toast?.tone).toBe('error');
    expect(toast?.message).toContain('导出失败');
    expect(toast?.message).toContain('没有 Tauri');
  });

  it('引擎打包失败：错误 toast，不弹成功提示', async () => {
    hoisted.pickSavePath.mockResolvedValue({ kind: 'picked', path: 'D:\\导出\\魂土1.zip' });
    hoisted.workflowExport.mockRejectedValue(new Error('模板文件被占用'));

    await exportWorkflowArchive('魂土1', 'S:\\work\\魂土1');

    const [toast] = useToastStore.getState().toasts;
    expect(toast?.tone).toBe('error');
    expect(toast?.message).toBe('导出失败：模板文件被占用');
    expect(toast?.actions).toBeUndefined();
  });

  it('引擎是旧进程（未知方法）：错误 toast 直接给「重启引擎」，点一下就能修好', async () => {
    const restart = vi.fn(() => Promise.resolve());
    useEngineStore.setState({ restart });
    hoisted.pickSavePath.mockResolvedValue({ kind: 'picked', path: 'D:\\导出\\魂土1.zip' });
    hoisted.workflowExport.mockRejectedValue(
      new Error('引擎返回错误: {"code":-32601,"message":"未知方法: workflow.export"}'),
    );

    await exportWorkflowArchive('魂土1', 'S:\\work\\魂土1');

    const [toast] = useToastStore.getState().toasts;
    expect(toast?.tone).toBe('error');
    expect(toast?.message).toContain('未知方法');
    expect(toast?.actions?.[0]?.label).toBe('重启引擎');

    toast?.actions?.[0]?.onClick();
    expect(restart).toHaveBeenCalledTimes(1);
  });
});

describe('workflowZipName', () => {
  it('补 .zip 后缀，已经有就不重复加（大小写不敏感）', () => {
    expect(workflowZipName('斗技')).toBe('斗技.zip');
    expect(workflowZipName('斗技.zip')).toBe('斗技.zip');
    expect(workflowZipName('斗技.ZIP')).toBe('斗技.ZIP');
    expect(workflowZipName('  ')).toBe('工作流.zip');
  });
});
