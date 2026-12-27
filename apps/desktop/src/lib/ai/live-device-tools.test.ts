import { describe, expect, it } from 'vitest';

import { previewToolCall } from './dry-run-preview';
import {
  devicePlatform,
  matchAndroidApp,
  parseAndroidKeyArgs,
  parseIosKeyArgs,
  parseLaunchAppArgs,
  parseMacosShortcutArgs,
  parseMouseScrollArgs,
  parseSwipeDirectionArgs,
  parseWindowsShortcutArgs,
} from './live-device-tools';

describe('双工设备常规操作解析', () => {
  it('解析 Android 常用按键并拒绝未知键', () => {
    expect(parseAndroidKeyArgs('{"key":"back"}')).toBe('back');
    expect(parseAndroidKeyArgs('{"key":"volume_mute"}')).toBe('volume_mute');
    expect(() => parseAndroidKeyArgs('{"key":"fly"}')).toThrow('android_key 仅支持');
    expect(() => parseAndroidKeyArgs('not-json')).toThrow('参数必须是有效 JSON 对象');
  });

  it('解析启动应用参数', () => {
    expect(parseLaunchAppArgs('{"app":" 微信 "}')).toBe('微信');
    expect(() => parseLaunchAppArgs('{}')).toThrow('需要 app');
  });

  it('解析方向滑动并限制时长', () => {
    expect(parseSwipeDirectionArgs('{"direction":"up"}')).toMatchObject({
      direction: 'up',
      x1: 0.5,
      y1: 0.78,
      x2: 0.5,
      y2: 0.22,
      durationMs: 260,
    });
    expect(parseSwipeDirectionArgs('{"direction":"left","durationMs":9999}').durationMs).toBe(2000);
    expect(() => parseSwipeDirectionArgs('{"direction":"diagonal"}')).toThrow('up/down/left/right');
  });

  it('解析 Windows 常用快捷指令', () => {
    expect(parseWindowsShortcutArgs('{"action":"show_desktop"}')).toMatchObject({
      keys: 'win+d',
      label: '显示桌面',
    });
    expect(parseWindowsShortcutArgs('{"action":"lock-screen"}')).toMatchObject({ keys: 'win+l', label: '锁屏' });
    expect(() => parseWindowsShortcutArgs('{"action":"format_disk"}')).toThrow('不支持该 action');
  });

  it('解析 iOS 按键、macOS 快捷指令和滚轮方向', () => {
    expect(parseIosKeyArgs('{"key":"home"}')).toBe('home');
    expect(parseIosKeyArgs('{"key":"siri"}')).toBe('siri');
    expect(() => parseIosKeyArgs('{"key":"back"}')).toThrow('ios_key 仅支持');
    expect(parseMacosShortcutArgs('{"action":"spotlight"}')).toMatchObject({ keys: 'cmd+space' });
    expect(parseMacosShortcutArgs('{"action":"lock-screen"}')).toMatchObject({ keys: 'ctrl+cmd+q' });
    expect(parseMouseScrollArgs('{"direction":"up"}')).toMatchObject({ amount: 3, deltaY: 3 });
    expect(parseMouseScrollArgs('{"direction":"down","amount":99}')).toMatchObject({
      amount: 10,
      deltaY: -10,
    });
    expect(() => parseMouseScrollArgs('{"direction":"left"}')).toThrow('up 或 down');
  });

  it('macOS 本机窗口虽然 kind=windows，仍按设备 id/URI 识别为 macOS', () => {
    expect(devicePlatform({ id: 'macos:89', uri: 'Mac:///?window=89', kind: 'windows' })).toBe('macos');
    expect(devicePlatform({ id: 'windows:10', uri: 'Windows:///?hwnd=10', kind: 'windows' })).toBe('windows');
    expect(devicePlatform({ id: 'ios:1', uri: 'iOS:///?udid=1', kind: 'ios' })).toBe('ios');
    expect(devicePlatform({ id: 'android:1', uri: 'Android:///?serial=1', kind: 'android' })).toBe('android');
  });

  it('按名称或包名匹配 Android 应用，多个匹配时要求补充', () => {
    const apps = [
      { packageName: 'com.tencent.mm', name: '微信' },
      { packageName: 'com.android.settings', name: '设置' },
      { packageName: 'com.example.settings', name: '设置工具' },
    ];
    expect(matchAndroidApp(apps, '微信')).toMatchObject({ kind: 'found', app: apps[0] });
    expect(matchAndroidApp(apps, 'com.tencent.mm')).toMatchObject({ kind: 'found', app: apps[0] });
    expect(matchAndroidApp(apps, '设置')).toMatchObject({ kind: 'found', app: apps[1] });
    expect(matchAndroidApp(apps, 'settings')).toMatchObject({ kind: 'ambiguous' });
    expect(matchAndroidApp(apps, '不存在')).toEqual({ kind: 'missing' });
  });

  it('演练模式能预览新直连工具且不产生设备操作', () => {
    expect(previewToolCall('android_key', '{"key":"back"}')).toMatchObject({ label: 'Android back' });
    expect(previewToolCall('android_launch_app', '{"app":"微信"}')).toMatchObject({ detail: '微信' });
    expect(previewToolCall('swipe_direction', '{"direction":"up"}')).toMatchObject({
      marker: { x: 0.5, y: 0.78, x2: 0.5, y2: 0.22 },
    });
    expect(previewToolCall('windows_shortcut', '{"action":"show_desktop"}')).toMatchObject({
      detail: 'win+d',
    });
    expect(previewToolCall('ios_key', '{"key":"home"}')).toMatchObject({ label: 'iOS 主屏幕' });
    expect(previewToolCall('macos_shortcut', '{"action":"spotlight"}')).toMatchObject({
      detail: 'cmd+space',
    });
    expect(previewToolCall('mouse_scroll', '{"direction":"down","amount":2}')).toMatchObject({
      label: '滚轮向下',
    });
  });
});
