import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { pickSavePath, revealPath } from '@/lib/window/native-export';

const save = vi.hoisted(() => vi.fn());
const invoke = vi.hoisted(() => vi.fn());

vi.mock('@tauri-apps/plugin-dialog', () => ({ save }));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

describe('pickSavePath', () => {
  beforeEach(() => {
    save.mockReset();
    invoke.mockReset();
  });

  it('用户选好路径就返回 picked，默认只过滤 zip', async () => {
    save.mockResolvedValue('D:\\exports\\斗技.zip');

    const outcome = await pickSavePath({ suggestedName: '斗技', title: '导出工作流' });

    expect(outcome).toEqual({ kind: 'picked', path: 'D:\\exports\\斗技.zip' });
    expect(save).toHaveBeenCalledWith({
      title: '导出工作流',
      defaultPath: '斗技',
      filters: [{ name: 'ZIP', extensions: ['zip'] }],
    });
    // 选路径就是选路径：不写盘、不调任何原生命令。
    expect(invoke).not.toHaveBeenCalled();
  });

  it('扩展名可由调用方覆盖，但仍复用同一个 ZIP 过滤器', async () => {
    save.mockResolvedValue('D:\\exports\\斗技.workflow');

    await pickSavePath({ suggestedName: '斗技.workflow', extensions: ['workflow'] });

    expect(save).toHaveBeenCalledWith({
      title: undefined,
      defaultPath: '斗技.workflow',
      filters: [{ name: 'ZIP', extensions: ['workflow'] }],
    });
  });

  it('路径两端空白会被去掉', async () => {
    save.mockResolvedValue('  D:\\exports\\斗技.zip  ');

    expect(await pickSavePath({ suggestedName: '斗技' })).toEqual({
      kind: 'picked',
      path: 'D:\\exports\\斗技.zip',
    });
  });

  it('对话框返回 null / 空串时是取消，不是失败', async () => {
    save.mockResolvedValue(null);
    expect(await pickSavePath({ suggestedName: '斗技' })).toEqual({ kind: 'cancelled' });

    save.mockResolvedValue('   ');
    expect(await pickSavePath({ suggestedName: '斗技' })).toEqual({ kind: 'cancelled' });

    save.mockResolvedValue('');
    expect(await pickSavePath({ suggestedName: '斗技' })).toEqual({ kind: 'cancelled' });
    expect(invoke).not.toHaveBeenCalled();
  });

  it('保存对话框抛错时降级为 unavailable，带原因', async () => {
    save.mockRejectedValue(new Error('权限被拒绝'));

    const outcome = await pickSavePath({ suggestedName: '斗技' });

    expect(outcome.kind).toBe('unavailable');
    expect(outcome.kind === 'unavailable' && outcome.reason).toContain('权限被拒绝');
  });
});

describe('revealPath', () => {
  beforeEach(() => {
    invoke.mockReset();
  });

  it('调用 Rust 的 reveal_path，成功返回 true', async () => {
    invoke.mockResolvedValue(undefined);

    await expect(revealPath('D:\\exports\\斗技.zip')).resolves.toBe(true);
    expect(invoke).toHaveBeenCalledWith('reveal_path', { path: 'D:\\exports\\斗技.zip' });
  });

  it('任何失败都只返回 false，不抛给界面', async () => {
    invoke.mockRejectedValue(new Error('路径不存在'));
    await expect(revealPath('D:\\exports\\斗技.zip')).resolves.toBe(false);
  });

  it('空路径直接 false，不调原生命令', async () => {
    await expect(revealPath('   ')).resolves.toBe(false);
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe('插件加载失败', () => {
  afterEach(() => {
    vi.doUnmock('@tauri-apps/plugin-dialog');
    vi.resetModules();
  });

  it('动态 import 抛错时降级为 unavailable', async () => {
    vi.resetModules();
    vi.doMock('@tauri-apps/plugin-dialog', () => {
      throw new Error('插件缺失');
    });

    const { pickSavePath: pickSavePathAfterReset } = await import('@/lib/window/native-export');
    const outcome = await pickSavePathAfterReset({ suggestedName: '斗技' });

    // vitest 会把 factory 抛错包装成自己的错误信息，这里只断言走到了"插件加载失败"这一支。
    expect(outcome.kind).toBe('unavailable');
    expect(outcome.kind === 'unavailable' && outcome.reason).toMatch(/^插件加载失败：/);
  });
});
