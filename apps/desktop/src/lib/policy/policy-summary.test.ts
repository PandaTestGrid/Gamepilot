import { describe, expect, it } from 'vitest';

import { policyNodeSummary, policySecondsLabel, policySkillSummary } from '@/lib/policy/policy-summary';
import type { PolicyNode } from '@/lib/policy/types';

function node(type: string, params: Record<string, unknown> = {}, children: PolicyNode[] = []): PolicyNode {
  return { id: `p_${type}`, type, label: '', claim: [], params, children };
}

describe('节点参数摘要（卡片/详情共用）', () => {
  it('识别条件：识别器与 且/或', () => {
    expect(policyNodeSummary(node('compare', { items: [{ key: 'detections.金币' }] }))).toBe('识别到 金币');
    expect(
      policyNodeSummary(node('compare', { items: [{ key: 'detections.金币' }, { key: 'detections.血条' }], mode: 'all' })),
    ).toBe('识别到 金币 且 血条');
    expect(
      policyNodeSummary(node('compare', { items: [{ key: 'detections.金币' }, { key: 'detections.血条' }], mode: 'any' })),
    ).toBe('识别到 金币 或 血条');
  });

  it('动作：点击/按键/文字/滑动/延时', () => {
    expect(policySkillSummary({ type: 'click', target: '按钮' })).toBe('点击 按钮');
    expect(policySkillSummary({ type: 'tap', x: 0.5, y: 0.25 })).toBe('点击 (0.5, 0.25)');
    expect(policySkillSummary({ type: 'key', name: 'back' })).toBe('按键 back');
    expect(policySkillSummary({ type: 'text', text: '你好' })).toBe('文字 你好');
    expect(policySkillSummary({ type: 'swipe', x: 0.5, y: 0.8, to: [0.5, 0.2] })).toBe('滑动 (0.5, 0.8) → (0.5, 0.2)');
    expect(policySkillSummary({ type: 'delay', duration_ms: 500 })).toBe('延时 500 毫秒');
    expect(policySkillSummary({ type: 'click' })).toBe('点击 未配置');
  });

  it('限制与守卫：次数/秒数/步数', () => {
    expect(policyNodeSummary(node('retry', { retries: 2, cooldown: 1 }))).toBe('重试 2 次 · 间隔 1 秒');
    expect(policyNodeSummary(node('retry', { retries: 0, cooldown: 0 }))).toBe('重试 0 次');
    expect(policyNodeSummary(node('timeout', { seconds: 2.5 }))).toBe('超时 2.5 秒');
    expect(policyNodeSummary(node('cooldown', { seconds: 1 }))).toBe('冷却 1 秒');
    expect(policyNodeSummary(node('delay', { seconds: 3 }))).toBe('延迟 3 秒');
    expect(policyNodeSummary(node('until', { max_iterations: 5 }))).toBe('最多 5 次');
    expect(policyNodeSummary(node('until', { max_iterations: 0 }))).toBe('不限次数');
    expect(policyNodeSummary(node('parallel', { mode: 'any' }))).toBe('任一成功');
    expect(policyNodeSummary(node('guard', {}, [node('compare'), node('skill'), node('skill')]))).toBe(
      '条件后执行 2 步',
    );
  });

  it('无参数节点返回空串（卡片不占额外行）', () => {
    expect(policyNodeSummary(node('sequence'))).toBe('');
    expect(policyNodeSummary(node('selector'))).toBe('');
    expect(policyNodeSummary(node('random_selector'))).toBe('');
    expect(policyNodeSummary(node('inverter'))).toBe('');
  });

  it('秒数格式化', () => {
    expect(policySecondsLabel(2, 0)).toBe('2 秒');
    expect(policySecondsLabel(2.5, 0)).toBe('2.5 秒');
    expect(policySecondsLabel(undefined, 1)).toBe('1 秒');
  });
});

describe('双击 / 长按 / 触点摘要', () => {
  it('节点卡摘要与运行参数一致', () => {
    expect(policySkillSummary({ type: 'double_click', target: '按钮' })).toBe('双击 按钮');
    expect(policySkillSummary({ type: 'long_press', x: 0.5, y: 0.5 })).toBe('长按 (0.5, 0.5) · 600ms');
    expect(policySkillSummary({ type: 'touch', phase: 'down', x: 0.25, y: 0.75 })).toBe('按下 (0.25, 0.75)');
    expect(policySkillSummary({ type: 'touch', phase: 'up', x: 0.25, y: 0.75 })).toBe('松开 (0.25, 0.75)');
  });
});
