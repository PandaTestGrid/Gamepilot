import { describe, expect, it } from 'vitest';

import { agentToolsForDevice } from '@/lib/ai/device-tool-routing';

describe('AI 工具按设备路由', () => {
  it('Windows 保留桌面输入工具，移除 Android/游戏专用操作', () => {
    const names = agentToolsForDevice('windows').map((tool) => tool.function.name);
    expect(names).toEqual(
      expect.arrayContaining(['analyze_screen', 'tap_screen', 'press_key', 'keyboard_control', 'type_text']),
    );
    for (const name of [
      'joystick_move',
      'move_start',
      'recover_game',
      'configure_keyboard_mapping',
    ]) {
      expect(names).not.toContain(name);
    }
  });

  it('Android/iOS 继续获得完整工具集', () => {
    const names = agentToolsForDevice('android').map((tool) => tool.function.name);
    expect(names).toEqual(expect.arrayContaining(['joystick_move', 'keyboard_control', 'type_text']));
  });

  it('插件模式追加插件工具，普通模式不暴露这些工具', () => {
    const normal = agentToolsForDevice('android').map((tool) => tool.function.name);
    const plugin = agentToolsForDevice('android', true).map((tool) => tool.function.name);
    const pluginNames = ['ask_plugin_user', 'create_plugin', 'list_plugins', 'open_plugin', 'test_plugin', 'run_plugin'];
    expect(plugin).toEqual(expect.arrayContaining([...pluginNames, 'tap_screen']));
    for (const name of pluginNames) {
      expect(normal).not.toContain(name);
    }
  });
});
