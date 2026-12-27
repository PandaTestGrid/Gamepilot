import { describe, expect, it } from 'vitest';

import {
  buildSlowBrainMessages,
  formatSlowBrainNotice,
  formatTimeline,
  parseSlowBrainResult,
} from '@/lib/ai/dual-brain-prompt';

describe('慢脑提示词与结果解析', () => {
  it('从代码块或说明文字中解析严格 JSON', () => {
    const result = parseSlowBrainResult(
      '```json\n{"decision":"verify","task_completed":false,"next_step":"点击右上角设置","reason":"还在列表页"}\n```',
    );
    expect(result).toEqual({
      decision: 'verify',
      taskCompleted: false,
      nextStep: '点击右上角设置',
      reason: '还在列表页',
    });
  });

  it('拒绝无效 decision、缺少下一步或非 JSON 输出', () => {
    expect(() => parseSlowBrainResult('{"decision":"maybe","next_step":"x"}')).toThrow(/decision/);
    expect(() => parseSlowBrainResult('{"decision":"verify","next_step":""}')).toThrow(/next_step/);
    expect(() => parseSlowBrainResult('不是 JSON')).toThrow(/JSON/);
  });

  it('完成判定会强制 task_completed=true 并格式化内部提示', () => {
    const result = parseSlowBrainResult('{"decision":"complete","next_step":"","reason":"设置页已关闭"}');
    expect(result.taskCompleted).toBe(true);
    expect(formatSlowBrainNotice(result)).toContain('慢脑复核');
    expect(formatSlowBrainNotice({ ...result, decision: 'plan', nextStep: '打开设置' }))
      .toContain('慢脑预规划：打开设置');
  });

  it('构建多模态慢脑请求并带共享时间线', () => {
    const messages = buildSlowBrainMessages({
      goal: '打开设置关闭 Wi-Fi',
      trigger: 'verify',
      timeline: [
        { at: 1000, kind: 'user', text: '打开设置关闭 Wi-Fi' },
        { at: 1600, kind: 'tool_call', text: 'tap_screen 0.9,0.1' },
        { at: 1800, kind: 'tool_result', text: 'tap_screen 成功' },
      ],
      frameDataUrl: 'data:image/jpeg;base64,AAAA',
    });
    expect(messages[0]?.role).toBe('system');
    expect(messages[0]?.content).toEqual(expect.stringContaining('后台慢脑'));
    const content = messages[1]?.content;
    expect(Array.isArray(content)).toBe(true);
    const parts = content as Array<Record<string, unknown>>;
    expect(parts[0]).toMatchObject({ type: 'text' });
    expect(String(parts[0]?.text)).toContain('当前目标：打开设置关闭 Wi-Fi');
    expect(String(parts[0]?.text)).toContain('tap_screen 成功');
    expect(parts[1]).toEqual({
      type: 'image_url',
      image_url: { url: 'data:image/jpeg;base64,AAAA' },
    });
    expect(formatTimeline([])).toBe('（无）');
  });
});
