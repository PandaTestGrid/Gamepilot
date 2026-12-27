import { describe, expect, it, vi } from 'vitest';
import { SpeechDispatch } from './speech-dispatch';
import { HttpAutomation, type HttpAutomationDependencies } from './http-automation';
import { deviceCommand } from './device-command';

function setup() {
  const deps: HttpAutomationDependencies = {
    fast: () => Promise.resolve({ kind: 'noop', text: '' }),
    slow: () => Promise.reject(new Error('不应触发复核')),
    capture: () => Promise.resolve({ dataUrl: 'FRAME', index: 1, ts: 1 }),
    execute: () => Promise.reject(new Error('不应操作设备')),
    report: vi.fn(), cancelActions: () => Promise.resolve(),
  };
  const loop = new HttpAutomation(deps);
  const partial = vi.spyOn(loop, 'partial').mockResolvedValue(false);
  const submit = vi.fn();
  const dispatch = new SpeechDispatch(loop, submit);
  const push = (text: string, final = false, id = 'one', early = true) => dispatch.update({ id, text, final }, early);
  return { loop, dispatch, partial, submit, push };
}

describe('流式语音调度', () => {
  it('不完整的开头与重复片段不触发请求；最终文字只提交一次', () => {
    const s = setup();
    s.push(''); s.push('请帮我打开'); s.push('打开');
    expect(s.partial).not.toHaveBeenCalled();
    s.push('帮我打开设置'); s.push('帮我打开设置'); s.push('帮我打开设置并');
    expect(s.partial).toHaveBeenCalledTimes(1);
    s.push('帮我打开设置并找到蓝牙');
    expect(s.partial).toHaveBeenCalledTimes(2);
    s.push('帮我打开设置并找到蓝牙', true); s.push('重复', true);
    expect(s.submit).toHaveBeenCalledExactlyOnceWith('帮我打开设置并找到蓝牙');
  });
  it('手动接管后的迟到最终转写不能重启设备；下一句仍可用', () => {
    const s = setup(); s.push('打开背包'); s.dispatch.interrupt(); s.push('打开背包', true);
    expect(s.submit).not.toHaveBeenCalled();
    s.push('返回', true, 'two'); expect(s.submit).toHaveBeenCalledExactlyOnceWith('返回');
  });
  it('用户关闭提前响应时仍可发送最终指令', () => {
    const s = setup(); s.push('帮我打开设置', false, 'one', false); s.push('帮我打开设置', true);
    expect(s.partial).not.toHaveBeenCalled(); expect(s.submit).toHaveBeenCalledExactlyOnceWith('帮我打开设置');
  });
  it('每句话最多探测五次，空白结尾不升级成设备指令', () => {
    const s = setup();
    for (let i = 0; i < 10; i++) s.push('帮我打开设置' + '让我看下'.repeat(i));
    expect(s.partial).toHaveBeenCalledTimes(5);
    s.push('', true); expect(s.submit).not.toHaveBeenCalled(); expect(s.dispatch.speaking).toBe(false);
  });
});

describe('按当前设备能力适配动作', () => {
  it('手机滚动转换为归一化滑动，桌面使用滚轮，禁止错发给宿主', () => {
    const data = JSON.stringify({ x: 0.45, y: 0.72, deltaX: 0, deltaY: 400 });
    expect(deviceCommand('ios', 'scroll_screen', data).name).toBe('swipe_screen');
    expect(deviceCommand('macos', 'scroll_screen', data)).toEqual({ name: 'mouse_scroll', json: '{"direction":"down","amount":4}' });
    expect(deviceCommand('ios', 'press_key', '{"key":"home"}').name).toBe('ios_key');
    expect(deviceCommand('android', 'open_app', '{"app":"设置"}').name).toBe('android_launch_app');
    expect(() => deviceCommand('ios', 'open_app', '{"app":"设置"}')).toThrow('不支持');
    expect(() => deviceCommand('windows', 'move_pointer', '{}')).toThrow('不支持');
  });
});
