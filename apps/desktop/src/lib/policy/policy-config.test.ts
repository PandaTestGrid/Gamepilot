import { describe, expect, it } from 'vitest';

import { policyConfigIssues, policyNodeIssues, policyParamIssues } from '@/lib/policy/policy-config';
import type { PolicyDoc, PolicyNode } from '@/lib/policy/types';

function node(id: string, type: string, params: Record<string, unknown> = {}, children: PolicyNode[] = []): PolicyNode {
  return { id, type, label: '', claim: [], params, children };
}

function docOf(root: PolicyNode | null): PolicyDoc {
  return { version: 1, name: '', meta: {}, root };
}

describe('策略可运行性检查', () => {
  it('识别条件绑识别器 + 动作有目标 → 通过', () => {
    const doc = docOf(
      node('root', 'sequence', {}, [
        node('cond', 'compare', { items: [{ key: 'detections.金币' }], mode: 'all' }),
        node('act', 'skill', { action: { type: 'click', target: '按钮' } }),
      ]),
    );
    expect(policyConfigIssues(doc)).toEqual([]);
  });

  it('识别条件没选图 / 绑了非识别器键 → 拦下', () => {
    expect(policyConfigIssues(docOf(node('root', 'compare', { items: [{ key: '' }] }))).join()).toContain(
      '还没有选识别器',
    );
    expect(policyConfigIssues(docOf(node('root', 'compare', { key: 'key', op: 'exists' }))).join()).toContain(
      '只能绑定识别器图片',
    );
  });

  it('动作缺字段 → 拦下', () => {
    expect(policyConfigIssues(docOf(node('root', 'skill', { action: {} }))).join()).toContain('还没有配置动作');
    expect(
      policyConfigIssues(docOf(node('root', 'skill', { action: { type: 'click' } }))).join(),
    ).toContain('缺目标或坐标');
    expect(
      policyConfigIssues(docOf(node('root', 'skill', { action: { type: 'delay' } }))).join(),
    ).toContain('缺时长');
  });

  it('结构问题仍然报（组合节点没子节点）', () => {
    expect(policyConfigIssues(docOf(node('root', 'selector'))).some((issue) => issue.includes('至少需要 1 个子节点'))).toBe(
      true,
    );
  });

  it('新节点类型的参数范围：延迟秒数 / 循环次数 / 重试次数', () => {
    const params = (type: string, values: Record<string, unknown>): string[] =>
      policyParamIssues(docOf(node('root', type, values)));
    expect(params('delay', { seconds: 1 })).toEqual([]);
    expect(params('delay', { seconds: 0 }).join()).toContain('秒数必须大于 0');
    expect(params('until', { max_iterations: 0 })).toEqual([]);
    expect(params('until', { max_iterations: 10000 })).toEqual([]);
    expect(params('until', { max_iterations: -1 }).join()).toContain('0..10000 的整数');
    expect(params('until', { max_iterations: 1.5 }).join()).toContain('0..10000 的整数');
    expect(params('retry', { retries: -1, cooldown: 0 }).join()).toContain('重试次数');
    expect(params('timeout', { seconds: 0 }).join()).toContain('秒数必须大于 0');
    expect(params('parallel', { mode: 'one' }).join()).toContain('完成条件');
  });

  it('新结构类型合法时通过：guard / random_selector / inverter / until', () => {
    const doc = docOf(
      node('root', 'sequence', {}, [
        node('g', 'guard', {}, [
          node('cond', 'compare', { items: [{ key: 'detections.危险' }] }),
          node('act', 'skill', { action: { type: 'click', target: '闪避' } }),
        ]),
        node('r', 'random_selector', {}, [node('inner', 'skill', { action: { type: 'key', name: 'back' } })]),
        node('inv', 'inverter', {}, [node('ok', 'compare', { items: [{ key: 'detections.安全' }] })]),
        node('u', 'until', { max_iterations: 3 }, [node('retryable', 'skill', { action: { type: 'click', x: 0.1, y: 0.2 } })]),
      ]),
    );
    expect(policyConfigIssues(doc)).toEqual([]);
    expect(policyParamIssues(doc)).toEqual([]);
  });

  it('节点级问题：结构 + 参数（详情面板用）', () => {
    const doc = docOf(
      node('root', 'sequence', {}, [
        node('g', 'guard', {}, [node('cond', 'compare', { items: [{ key: 'detections.危险' }] })]),
        node('d', 'delay', { seconds: 0 }, [node('inner', 'skill')]),
      ]),
    );
    expect(policyNodeIssues(doc, 'g').join()).toContain('至少需要 2 个子节点');
    expect(policyNodeIssues(doc, 'd').join()).toContain('秒数必须大于 0');
    expect(policyNodeIssues(doc, 'cond')).toEqual([]);
    expect(policyNodeIssues(doc, null)).toEqual([]);
    expect(policyNodeIssues(doc, 'ghost')).toEqual([]);
  });
});

describe('动作类型补齐（对齐流程图动作组）', () => {
  it('双击 / 长按（带时长）/ 触点（带相位与坐标）→ 通过', () => {
    for (const action of [
      { type: 'double_click', x: 0.5, y: 0.5 },
      { type: 'long_press', x: 0.5, y: 0.5, duration_ms: 600 },
      { type: 'touch', phase: 'down', x: 0.5, y: 0.5 },
    ]) {
      expect(policyConfigIssues(docOf(node('root', 'skill', { action })))).toEqual([]);
    }
  });

  it('长按缺时长 / 触点缺相位或坐标 → 拦下', () => {
    expect(
      policyConfigIssues(docOf(node('root', 'skill', { action: { type: 'long_press', x: 0.5, y: 0.5, duration_ms: 0 } }))).join(),
    ).toContain('长按动作缺按住时长');
    expect(
      policyConfigIssues(docOf(node('root', 'skill', { action: { type: 'touch', phase: '', x: 0.5, y: 0.5 } }))).join(),
    ).toContain('触点动作缺触点类型');
    expect(
      policyConfigIssues(docOf(node('root', 'skill', { action: { type: 'touch', phase: 'down' } }))).join(),
    ).toContain('触点动作缺坐标');
  });
});
