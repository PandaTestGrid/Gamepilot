import { describe, expect, it } from 'vitest';

import { previewToolCall } from '@/lib/ai/dry-run-preview';

describe('AI 演练预览', () => {
  it('点击类工具返回落点与未执行说明', () => {
    const preview = previewToolCall('tap_screen', '{"x":0.25,"y":0.75}');
    expect(preview).not.toBeNull();
    expect(preview?.content).toContain('未执行');
    expect(preview?.marker).toEqual({ x: 0.25, y: 0.75 });
  });

  it('滑动返回起止点，键盘返回无坐标标记', () => {
    expect(previewToolCall('swipe_screen', '{"x1":0.1,"y1":0.2,"x2":0.8,"y2":0.9}')?.marker).toEqual({
      x: 0.1,
      y: 0.2,
      x2: 0.8,
      y2: 0.9,
    });
    const key = previewToolCall('press_key', '{"key":"enter"}');
    expect(key?.content).toContain('enter');
    expect(key?.marker).toEqual({});
  });

  it('非设备动作工具不拦截，参数坏掉也不抛错', () => {
    expect(previewToolCall('read_workflow', '{}')).toBeNull();
    expect(previewToolCall('tap_screen', 'not json')?.content).toContain('演练：点击');
  });

  it('文字输入也由演练拦截，不执行输入', () => {
    expect(previewToolCall('type_text', '{"text":"早上好"}')?.content).toContain('未执行');
  });
  it('插件安装与执行在演练模式下只预览，不真正执行', () => {
    expect(previewToolCall('create_plugin', '{"name":"红点统计"}')?.content).toContain('未安装');
    expect(previewToolCall('run_plugin', '{"extension":"a","command":"b"}')?.content).toContain('未执行');
  });

});
