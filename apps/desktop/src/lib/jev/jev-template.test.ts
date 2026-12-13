import { describe, expect, it } from 'vitest';

import { compileJevGraph } from '@/lib/jev/jev-compile';
import { match3Template } from '@/lib/jev/jev-template';

describe('消消乐模板', () => {
  it('两个选格子问题 + 起终点滑动，编译无错误', () => {
    const { meta, graph } = match3Template(['狐狸', '熊', '蓝鸟']);
    const { automation, issues } = compileJevGraph(graph, meta);

    expect(issues).toEqual([]);
    expect(automation.goal).toContain('消消乐');
    expect(automation.recognizers).toEqual(['狐狸', '熊', '蓝鸟']);
    const choiceQuestions = automation.questions.filter((question) => question.type === 'choice');
    expect(choiceQuestions).toHaveLength(2);
    expect(choiceQuestions.every((question) => question.options.kind === 'elements')).toBe(true);
    expect(automation.actions[0]).toMatchObject({
      kind: 'swipe',
      from: { kind: 'answer' },
      to: { kind: 'answer' },
    });
    expect(automation.actions[0]?.kind === 'swipe' ? automation.actions[0].label : '').toBe('交换两个格子');
  });
});
