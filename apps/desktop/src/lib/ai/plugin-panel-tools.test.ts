import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ExtensionInfo, ExtensionUiNode, ExtensionView, ExtensionViewPayload } from '@/lib/rpc/extensions';
import { registerExtensionPanel } from '@/lib/window/extension-panel-registry';
import { extensionPanelKey, useExtensionWorkbench } from '@/stores/extension-workbench.store';
import { useWorkspaceModeStore } from '@/stores/workspace-mode.store';
import { executePluginPanelTool, type PluginPanelContext } from './plugin-panel-tools';

const api = vi.hoisted(() => ({ listExtensions: vi.fn() }));
vi.mock('@/lib/rpc/extensions', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  listExtensions: api.listExtensions,
}));

const main: ExtensionView = { id: 'main', title: '计数器' };
const extension = (overrides: Partial<ExtensionInfo> = {}): ExtensionInfo => ({
  id: 'qa.counter', name: '计数器', version: '1.0.0', installed: true, enabled: true,
  views: [main], commands: [], manifestVersion: 2, apiVersion: 1,
  engines: { gamepilot: '>=0.2.0' }, platforms: ['windows-x64'],
  runtime: { type: 'python', status: 'active' }, ...overrides,
});
const payload = (count: number, ui?: ExtensionUiNode): ExtensionViewPayload => ({
  extension: { id: 'qa.counter', name: '计数器', version: '1.0.0' }, view: main,
  state: { count, private: 'panel-only' },
  ui: ui ?? { type: 'stack', children: [
    { type: 'text', text: `当前计数：${count}` },
    { type: 'button', label: '增加一', action: 'inc', values: { by: 1 } },
  ] },
});
const context = (overrides: Partial<PluginPanelContext> = {}): PluginPanelContext => ({
  signal: new AbortController().signal, checkScope: vi.fn(),
  releaseInput: vi.fn(() => Promise.resolve()), ...overrides,
});

let mounted = payload(0);
let unregister = (): void => undefined;
let runAction = vi.fn((_action: string, _values: Record<string, unknown>) => Promise.resolve(mounted));

function mount(initial = payload(0), id = 'qa.counter'): void {
  unregister();
  mounted = initial;
  let panel = {
    payload: initial,
    runAction: async (action: string, values: Record<string, unknown>) => {
      const next = await runAction(action, values);
      // Mirror the React adapter replacing its one live registration after update.
      mounted = next;
      unregister();
      panel = { ...panel, payload: next };
      unregister = registerExtensionPanel(id, main.id, { panel });
      return next;
    },
  };
  unregister = registerExtensionPanel(id, main.id, { panel });
}

beforeEach(() => {
  vi.clearAllMocks();
  unregister();
  unregister = (): void => undefined;
  runAction = vi.fn((_action: string, _values: Record<string, unknown>) => Promise.resolve(mounted));
  useExtensionWorkbench.setState({ panels: [], activeKey: null });
  useWorkspaceModeStore.setState({ mode: null });
  api.listExtensions.mockResolvedValue({ root: '', extensions: [extension()] });
});
afterEach(() => { unregister(); });

describe('AI 插件面板工具', () => {
  it('按准确名称打开，只返回可用按钮，不执行控件', async () => {
    mount(payload(0, { type: 'row', children: [
      { type: 'button', label: '增加一', action: 'inc' },
      { type: 'button', label: '删除', action: 'remove', disabled: true },
    ] }));
    const ctx = context();
    const outcome = await executePluginPanelTool('open_plugin', { extension: '计数器' }, ctx);
    expect(useWorkspaceModeStore.getState().mode).toBe('extension');
    expect(useExtensionWorkbench.getState().activeKey).toBe('qa.counter/main');
    expect(JSON.parse(outcome.content)).toEqual({
      extension: 'qa.counter', view: 'main', opened: true, supportsButtonTest: true, availableButtons: ['增加一'],
    });
    expect(outcome.plugin).toMatchObject({ kind: 'opened', extensionId: 'qa.counter', view: main });
    expect(runAction).not.toHaveBeenCalled();
    expect(ctx.releaseInput).not.toHaveBeenCalled();
  });

  it('释放输入后直接执行当前面板按钮，复用声明参数和面板 state，只回传断言与界面变化', async () => {
    mount(payload(0));
    runAction.mockResolvedValueOnce(payload(1));
    const ctx = context();
    const outcome = await executePluginPanelTool('test_plugin', {
      extension: 'qa.counter', button: '增加一', values: { by: 99 }, expectText: '当前计数：1',
    }, ctx);
    expect(ctx.releaseInput).toHaveBeenCalledOnce();
    expect(runAction).toHaveBeenCalledWith('inc', { by: 1 });
    expect(JSON.parse(outcome.content)).toEqual({
      extension: 'qa.counter', view: 'main', executed: true, changed: true,
      before: { passed: false, text: false, imageNode: undefined },
      after: { passed: true, text: true, imageNode: undefined },
    });
    expect(outcome.content).not.toContain('panel-only');
    expect(outcome.plugin).toMatchObject({ kind: 'action-tested', action: { button: '增加一', detail: '符合预期' } });
  });

  it('无预期且界面不变时报告已执行但不判定通过，执行前已满足的断言单独标注', async () => {
    mount(payload(2));
    runAction.mockResolvedValueOnce(payload(2, { type: 'stack', children: [
      { type: 'text', text: '当前计数：2' }, { type: 'button', label: '增加一', action: 'different' },
    ] }));
    const noExpect = await executePluginPanelTool('test_plugin', { button: '增加一' }, context());
    expect(JSON.parse(noExpect.content)).toMatchObject({ executed: true, changed: false });
    expect(noExpect.plugin).toMatchObject({ action: { detail: '面板无变化' } });

    mount(payload(2));
    runAction.mockResolvedValueOnce(payload(3));
    const already = await executePluginPanelTool('test_plugin', { button: '增加一', expectText: '当前计数：' }, context());
    expect(already.plugin).toMatchObject({ action: { detail: '符合预期（执行前已满足）' } });
  });

  it('断言包含图片节点时报告缺失，不把执行成功当成断言通过', async () => {
    mount(payload(0));
    runAction.mockResolvedValueOnce(payload(1));
    const outcome = await executePluginPanelTool('test_plugin', {
      button: '增加一', expectText: '当前计数：1', expectImage: true,
    }, context());
    expect(JSON.parse(outcome.content)).toMatchObject({ executed: true, changed: true, after: { passed: false, text: true, imageNode: false } });
    expect(outcome.plugin).toMatchObject({ action: { detail: '不符合预期' } });
  });

  it('测试失败保留可诊断的原因，不带出密钥、图片或完整长输出', async () => {
    mount(payload(0));
    runAction.mockRejectedValueOnce(new Error(
      `UI state too large token=abcdefgh123 data:image/jpeg;base64,aGVsbG8= ${'内容'.repeat(500)}`,
    ));
    const failure = executePluginPanelTool('test_plugin', { button: '增加一' }, context());
    await expect(failure).rejects.toThrow('UI state too large token=*** [图片]');
    await expect(failure).rejects.not.toThrow(/abcdefgh123|aGVsbG8|(?:内容){300}|panel-only/);
  });

  it('释放输入时面板被关闭，不执行原按钮', async () => {
    mount(payload(0));
    const ctx = context({ releaseInput: () => Promise.resolve().then(() => useWorkspaceModeStore.getState().close()) });
    await expect(executePluginPanelTool('test_plugin', { button: '增加一' }, ctx)).rejects.toThrow('插件面板已关闭或切换');
    expect(runAction).not.toHaveBeenCalled();
  });

  it('释放输入时面板状态变化，不执行旧按钮', async () => {
    mount(payload(0));
    const ctx = context({ releaseInput: () => Promise.resolve().then(() => mount(payload(1))) });
    await expect(executePluginPanelTool('test_plugin', { button: '增加一' }, ctx)).rejects.toThrow('插件面板已变化');
    expect(runAction).not.toHaveBeenCalled();
  });

  const unavailableButtons: readonly [string, ExtensionUiNode, string][] = [
    ['多个同名按钮', { type: 'row', children: [{ type: 'button', label: '增加一', action: 'a' }, { type: 'button', label: '增加一', action: 'b' }] }, '面板上有多个同名按钮，未执行'],
    ['按钮已禁用', { type: 'button', label: '增加一', action: 'inc', disabled: true }, '按钮已禁用，未执行'],
    ['找不到指定按钮', { type: 'button', label: '删除', action: 'remove' }, '面板上找不到指定按钮'],
  ];
  it.each(unavailableButtons)('%s 时不释放输入或执行动作', async (_name, ui, message) => {
    mount(payload(0, ui));
    const ctx = context();
    await expect(executePluginPanelTool('test_plugin', { button: '增加一' }, ctx)).rejects.toThrow(message);
    expect(ctx.releaseInput).not.toHaveBeenCalled();
    expect(runAction).not.toHaveBeenCalled();
  });

  it('网页插件可打开但不注入按钮测试，也不打开后被拒绝', async () => {
    const web = { ...main, kind: 'web' as const, entry: 'ui/index.html' };
    api.listExtensions.mockResolvedValue({ root: '', extensions: [extension({ views: [web] })] });
    await expect(executePluginPanelTool('test_plugin', { button: '开始' }, context())).rejects.toThrow('网页插件不支持自动按钮测试');
    expect(useWorkspaceModeStore.getState().mode).toBeNull();
  });

  it('省略目标时使用最近插件结果，无法唯一确定就拒绝', async () => {
    const other = extension({ id: 'qa.other', name: '另一个' });
    api.listExtensions.mockResolvedValue({ root: '', extensions: [extension(), other] });
    mount({ ...payload(0), extension: { id: other.id, name: other.name, version: other.version } }, other.id);
    await executePluginPanelTool('open_plugin', {}, context({ recent: { extensionId: other.id, view: main } }));
    expect(useExtensionWorkbench.getState().activeKey).toBe(extensionPanelKey('qa.other', 'main'));
    expect(useWorkspaceModeStore.getState().mode).toBe('extension');
    useWorkspaceModeStore.setState({ mode: null });
    useExtensionWorkbench.setState({ panels: [], activeKey: null });
    await expect(executePluginPanelTool('open_plugin', {}, context())).rejects.toThrow('请指定要打开或测试的已启用插件');
    api.listExtensions.mockResolvedValue({ root: '', extensions: [extension(), extension({ id: 'qa.same', name: '计数器' })] });
    await expect(executePluginPanelTool('open_plugin', { extension: '计数器' }, context())).rejects.toThrow('多个同名插件');
  });

  it('面板停在旧失败上时先触发一次重载，重载成功就继续打开', async () => {
    const retry = vi.fn(() => mount(payload(0)));
    unregister = registerExtensionPanel('qa.counter', main.id, {
      failed: true, message: '引擎返回错误: UI state too large', retry,
    });
    const outcome = await executePluginPanelTool('open_plugin', { extension: '计数器' }, context());
    expect(retry).toHaveBeenCalledTimes(1);
    expect(JSON.parse(outcome.content)).toMatchObject({ opened: true });
  });

  it('重载后仍然失败时把面板的真实报错带给调用方', async () => {
    const stayFailed = (): void => {
      unregister();
      unregister = registerExtensionPanel('qa.counter', main.id, {
        failed: true, message: '引擎返回错误: UI state too large', retry: stayFailed,
      });
    };
    stayFailed();
    await expect(executePluginPanelTool('open_plugin', { extension: '计数器' }, context()))
      .rejects.toThrow('插件面板加载或更新失败：引擎返回错误: UI state too large');
  });

  it('多视图必须指定，禁用或已卸载插件不可作为目标', async () => {
    const two = extension({ views: [main, { id: 'second', title: '第二页' }] });
    api.listExtensions.mockResolvedValue({ root: '', extensions: [two] });
    await expect(executePluginPanelTool('open_plugin', {}, context())).rejects.toThrow('多个面板');
    await expect(executePluginPanelTool('open_plugin', { view: 'missing' }, context())).rejects.toThrow('找不到指定的插件面板');
    api.listExtensions.mockResolvedValue({ root: '', extensions: [extension({ enabled: false })] });
    await expect(executePluginPanelTool('open_plugin', { extension: '计数器' }, context())).rejects.toThrow('找不到这个已启用插件的面板');
  });
});
