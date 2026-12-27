import { beforeEach, describe, expect, it, vi } from 'vitest';

import { executeToolCall } from '@/lib/ai/agent-tool-exec';
import { PLUGIN_MODE_PROMPT } from './plugin-tool-defs';

const api = vi.hoisted(() => ({
  createExtension: vi.fn(),
  listExtensions: vi.fn(),
  loadExtensionView: vi.fn(),
  runExtensionCommand: vi.fn(),
}));

vi.mock('@/lib/rpc/extensions', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createExtension: api.createExtension,
  listExtensions: api.listExtensions,
  loadExtensionView: api.loadExtensionView,
  runExtensionCommand: api.runExtensionCommand,
}));

beforeEach(() => {
  vi.clearAllMocks();
  api.listExtensions.mockResolvedValue({ root: '', extensions: [] });
});

describe('AI 插件工具', () => {
  it('插件生成规范给出 form 字段结构，要求用 kind 而不是删掉输入框', () => {
    expect(PLUGIN_MODE_PROMPT).toContain('"fields":[{"name":"name","label":"轨迹名称","kind":"text"');
    expect(PLUGIN_MODE_PROMPT).toContain('键名是 kind，不是 type');
    expect(PLUGIN_MODE_PROMPT).toContain('不要因为校验错误删掉用户要求的输入功能');
    expect(PLUGIN_MODE_PROMPT).toContain('select 必须提供非空 options');
  });

  it('插件生成规范说明 state 上限，截图不进 state', () => {
    expect(PLUGIN_MODE_PROMPT).toContain('256 KiB');
    expect(PLUGIN_MODE_PROMPT).toContain('UI state too large');
    expect(PLUGIN_MODE_PROMPT).toContain('ctx.data_dir');
  });

  it('create_plugin 需要完全权限，安装后派发扩展刷新事件', async () => {
    const call = {
      id: 'create',
      type: 'function' as const,
      function: {
        name: 'create_plugin',
        arguments: JSON.stringify({
          id: 'personal.echo',
          name: 'Echo',
          description: '回显参数',
          view: { title: 'Echo', render: 'return {"ui": {"type": "text", "text": "Echo"}}' },
          commands: [{ id: 'echo', title: '回显', code: 'return args' }],
        }),
      },
    };
    await expect(executeToolCall(call, 'control')).rejects.toThrow(/控制/);
    expect(api.createExtension).not.toHaveBeenCalled();

    api.createExtension.mockResolvedValue({
      id: 'personal.echo',
      name: 'Echo',
      version: '1.0.0',
      installed: true,
      enabled: true,
      commands: [{ id: 'echo', title: '回显' }],
      views: [{ id: 'main', title: 'Echo' }],
    });
    const changed = vi.fn();
    window.addEventListener('gamepilot:extensions-changed', changed);
    try {
      const outcome = await executeToolCall(call, 'full');
      expect(api.createExtension).toHaveBeenCalledWith({
        id: 'personal.echo',
        name: 'Echo',
        description: '回显参数',
        view: { title: 'Echo', render: 'return {"ui": {"type": "text", "text": "Echo"}}' },
        commands: [{ id: 'echo', title: '回显', code: 'return args' }],
      });
      expect(changed).toHaveBeenCalledOnce();
      expect(JSON.parse(outcome.content)).toMatchObject({ views: [{ id: 'main', title: 'Echo' }] });
      expect(outcome.label).toBe('创建插件');
    } finally {
      window.removeEventListener('gamepilot:extensions-changed', changed);
    }
  });

  it('run_plugin 可验证面板加载，不执行控件或把面板数据送给模型', async () => {
    api.loadExtensionView.mockResolvedValue({
      extension: { id: 'personal.echo', name: 'Echo', version: '1.0.0' },
      view: { id: 'main', title: 'Echo' },
      ui: { type: 'text', text: 'private panel payload' },
    });
    const outcome = await executeToolCall({
      id: 'view',
      type: 'function',
      function: { name: 'run_plugin', arguments: '{"extension":"personal.echo","view":"main"}' },
    }, 'full');
    expect(api.loadExtensionView).toHaveBeenCalledWith('personal.echo', 'main');
    expect(api.runExtensionCommand).not.toHaveBeenCalled();
    expect(JSON.parse(outcome.content)).toEqual({ extension: 'personal.echo', view: 'main', title: 'Echo', loaded: true });
  });

  it('run_plugin 立即执行 extension.command，list_plugins 只返回启用插件', async () => {
    api.runExtensionCommand.mockResolvedValue({ result: { pong: true } });
    const run = await executeToolCall(
      {
        id: 'run',
        type: 'function',
        function: {
          name: 'run_plugin',
          arguments: '{"extension":"personal.echo","command":"echo","args":{"x":1}}',
        },
      },
      'full',
    );
    expect(api.runExtensionCommand).toHaveBeenCalledWith('personal.echo', 'echo', { x: 1 });
    expect(run.content).toContain('"pong":true');
    expect(run.detail).toBe('personal.echo/echo');

    api.listExtensions.mockResolvedValue({
      root: '',
      extensions: [
        {
          id: 'a',
          name: 'A',
          version: '1.0.0',
          manifestVersion: 2,
          apiVersion: 1,
          engines: { gamepilot: '>=0.2.0' },
          platforms: ['windows-x64'],
          enabled: true,
          installed: true,
          commands: [{ id: 'go', title: '运行' }],
          views: [],
          runtime: { type: 'python', status: 'inactive' },
        },
        {
          id: 'b',
          name: 'B',
          version: '1.0.0',
          manifestVersion: 2,
          apiVersion: 1,
          engines: { gamepilot: '>=0.2.0' },
          platforms: ['windows-x64'],
          enabled: false,
          installed: true,
          commands: [{ id: 'off', title: '关闭' }],
          views: [],
          runtime: { type: 'python', status: 'inactive' },
        },
      ],
    });
    const listed = await executeToolCall(
      { id: 'list', type: 'function', function: { name: 'list_plugins', arguments: '{}' } },
      'readonly',
    );
    expect(listed.content).toContain('"id":"a"');
    expect(listed.content).not.toContain('"id":"b"');
  });

  it('打开和测试仅允许插件模式的完全权限，未进入插件模式时不读取面板', async () => {
    const panelContext = {
      signal: new AbortController().signal,
      checkScope: vi.fn(),
      releaseInput: vi.fn(() => Promise.resolve()),
    };
    const call = (name: string) => ({
      id: name,
      type: 'function' as const,
      function: { name, arguments: JSON.stringify({ button: '增加一' }) },
    });
    for (const name of ['open_plugin', 'test_plugin']) {
      await expect(executeToolCall(call(name), 'readonly', undefined, { pluginPanel: panelContext })).rejects.toThrow(/只读/);
      await expect(executeToolCall(call(name), 'control', undefined, { pluginPanel: panelContext })).rejects.toThrow(/完全权限/);
      await expect(executeToolCall(call(name), 'full')).rejects.toThrow('请先开启插件模式');
      await expect(executeToolCall(call(name), 'full', undefined, { delegated: true, pluginPanel: panelContext })).rejects.toThrow('请先开启插件模式');
    }
    expect(api.listExtensions).not.toHaveBeenCalled();
    expect(panelContext.releaseInput).not.toHaveBeenCalled();
  });
});
