import { describe, expect, it } from 'vitest';

import {
  compileJevGraph,
  createJevBlock,
  parseJevAutomation,
  type JevActionBlock,
  type JevEdge,
  type JevGraph,
  type JevMeta,
  type JevQuestionBlock,
  type JevStopBlock,
} from '@/lib/jev/jev-compile';

const META: JevMeta = {
  goal: '打副本',
  recognizers: ['金币', '按钮'],
  intervalMs: 1200,
  confidence: 0.6,
  maxSteps: 50,
};

function choiceQuestion(overrides: Partial<JevQuestionBlock> = {}): JevQuestionBlock {
  return {
    id: 'jq_what',
    kind: 'question',
    mode: 'choice',
    instructions: '去哪儿？',
    optionsKind: 'fixed',
    options: [
      { value: 'left', label: '左边' },
      { value: 'right', label: '右边' },
    ],
    ...overrides,
  };
}

function noulQuestion(overrides: Partial<JevQuestionBlock> = {}): JevQuestionBlock {
  return {
    id: 'jq_stop',
    kind: 'question',
    mode: 'noul',
    instructions: '可以停下吗？',
    optionsKind: 'fixed',
    options: [],
    ...overrides,
  };
}

function action(overrides: Partial<JevActionBlock> = {}): JevActionBlock {
  return {
    id: 'ja_go',
    kind: 'action',
    actionKind: 'tap',
    label: '点击目标',
    targetKind: 'fixed-point',
    targetLabel: '',
    x: 0.5,
    y: 0.5,
    directionKind: 'fixed',
    direction: 'up',
    fromKind: 'center',
    fromX: 0.5,
    fromY: 0.5,
    toKind: 'none',
    toX: 0.5,
    toY: 0.5,
    ms: 1000,
    ...overrides,
  };
}

function stopBlock(overrides: Partial<JevStopBlock> = {}): JevStopBlock {
  return { id: 'js_stop', kind: 'stop', threshold: 0.8, ...overrides };
}

function edge(source: string, target: string, targetHandle: JevEdge['targetHandle']): JevEdge {
  return { id: `${source}->${target}:${targetHandle}`, source, target, sourceHandle: 'answer', targetHandle };
}

describe('Jev 积木编译', () => {
  it('选择题答案连到点击目标、是/否连到停止，头部字段一起进文档', () => {
    const graph: JevGraph = {
      blocks: [choiceQuestion(), noulQuestion(), action({ targetKind: 'answer' }), stopBlock()],
      edges: [edge('jq_what', 'ja_go', 'target'), edge('jq_stop', 'js_stop', 'stop')],
    };

    const { automation, issues, runIssues } = compileJevGraph(graph, META);

    expect(issues).toEqual([]);
    expect(runIssues).toEqual([]);
    expect(automation).toMatchObject({
      version: 1,
      goal: '打副本',
      recognizers: ['金币', '按钮'],
      intervalMs: 1200,
      confidence: 0.6,
      maxSteps: 50,
    });
    expect(automation.questions).toEqual([
      {
        id: 'jq_what',
        type: 'choice',
        instructions: '去哪儿？',
        options: {
          kind: 'fixed',
          items: [
            { value: 'left', label: '左边' },
            { value: 'right', label: '右边' },
          ],
        },
      },
      { id: 'jq_stop', type: 'noul', instructions: '可以停下吗？' },
    ]);
    expect(automation.actions).toEqual([
      {
        id: 'ja_go',
        label: '点击目标',
        kind: 'tap',
        target: { kind: 'answer', questionId: 'jq_what' },
      },
    ]);
    expect(automation.stop).toEqual({ questionId: 'jq_stop', threshold: 0.8 });
  });

  it('tap 支持固定识别器 / 固定坐标，swipe 方向可来自答案，wait 用毫秒', () => {
    const graph: JevGraph = {
      blocks: [
        choiceQuestion(),
        action({ id: 'ja_label', targetKind: 'fixed-label', targetLabel: '挑战按钮' }),
        action({ id: 'ja_point', targetKind: 'fixed-point', x: 0.2, y: 0.3 }),
        action({ id: 'ja_swipe', actionKind: 'swipe', directionKind: 'answer', targetKind: 'fixed-point' }),
        action({ id: 'ja_wait', actionKind: 'wait', ms: 750 }),
      ],
      edges: [edge('jq_what', 'ja_swipe', 'direction')],
    };

    const { automation, issues } = compileJevGraph(graph, META);

    expect(issues).toEqual([]);
    expect(automation.actions.map((item) => item.kind)).toEqual(['tap', 'tap', 'swipe', 'wait']);
    expect(automation.actions[0]).toMatchObject({ target: { kind: 'fixed-label', label: '挑战按钮' } });
    expect(automation.actions[1]).toMatchObject({ target: { kind: 'fixed-point', x: 0.2, y: 0.3 } });
    expect(automation.actions[2]).toMatchObject({
      direction: { kind: 'answer', questionId: 'jq_what' },
    });
    expect(automation.actions[3]).toMatchObject({ kind: 'wait', ms: 750 });
  });

  it('swipe 起点能绑定问题答案，反编译后保留 from 连线', () => {
    const graph: JevGraph = {
      blocks: [
        choiceQuestion(),
        action({ id: 'ja_swap', actionKind: 'swipe', fromKind: 'answer', direction: 'right' }),
      ],
      edges: [edge('jq_what', 'ja_swap', 'from')],
    };

    const { automation, issues } = compileJevGraph(graph, META);

    expect(issues).toEqual([]);
    expect(automation.actions[0]).toMatchObject({
      kind: 'swipe',
      from: { kind: 'answer', questionId: 'jq_what' },
      direction: { kind: 'fixed', value: 'right' },
    });
    const parsed = parseJevAutomation(automation);
    expect(parsed.graph.blocks).toContainEqual(
      expect.objectContaining({ id: 'ja_swap', fromKind: 'answer' }),
    );
    expect(parsed.graph.edges).toContainEqual(
      expect.objectContaining({ source: 'jq_what', target: 'ja_swap', targetHandle: 'from' }),
    );
  });

  it('swipe 起终点都来自答案（消消乐换格）', () => {
    const graph: JevGraph = {
      blocks: [
        choiceQuestion(),
        action({ id: 'ja_swap', actionKind: 'swipe', fromKind: 'answer', toKind: 'answer' }),
      ],
      edges: [edge('jq_what', 'ja_swap', 'from'), edge('jq_what', 'ja_swap', 'to')],
    };

    const { automation, issues } = compileJevGraph(graph, META);

    expect(issues).toEqual([]);
    expect(automation.actions[0]).toMatchObject({
      kind: 'swipe',
      from: { kind: 'answer', questionId: 'jq_what' },
      to: { kind: 'answer', questionId: 'jq_what' },
    });
    const parsed = parseJevAutomation(automation);
    expect(parsed.graph.blocks).toContainEqual(
      expect.objectContaining({ id: 'ja_swap', fromKind: 'answer', toKind: 'answer' }),
    );
    expect(parsed.graph.edges).toContainEqual(
      expect.objectContaining({ source: 'jq_what', target: 'ja_swap', targetHandle: 'to' }),
    );
  });

  it('校验返回中文问题：未连接的答案引用、停止必须接是/否、id 重复、空选项、等待时长', () => {
    const unconnected = compileJevGraph(
      {
        blocks: [choiceQuestion(), action({ targetKind: 'answer' })],
        edges: [],
      },
      META,
    );
    expect(unconnected.issues).toContain('动作「点击目标」的点击目标还没有连接问题');

    const wrongStopSource = compileJevGraph(
      {
        blocks: [choiceQuestion(), action(), stopBlock()],
        edges: [edge('jq_what', 'js_stop', 'stop')],
      },
      META,
    );
    expect(wrongStopSource.issues).toContain('停止条件必须连接「是/否」问题');

    const looseStop = compileJevGraph(
      { blocks: [action(), stopBlock()], edges: [] },
      META,
    );
    expect(looseStop.issues).toContain('停止条件还没有连接「是/否」问题');

    const duplicate = compileJevGraph(
      { blocks: [action(), action()], edges: [] },
      META,
    );
    expect(duplicate.issues).toContain('积木 id 重复：ja_go');

    const emptyOptions = compileJevGraph(
      { blocks: [action(), choiceQuestion({ options: [] })], edges: [] },
      META,
    );
    expect(emptyOptions.issues).toContain('问题「去哪儿？」还没有选项');

    const badWait = compileJevGraph(
      { blocks: [action({ actionKind: 'wait', ms: 0 })], edges: [] },
      META,
    );
    expect(badWait.issues).toContain('动作「点击目标」的等待时长要大于 0 毫秒');
  });

  it('只拦运行的问题（还没动作 / 是/否问题没接停止）不挡保存', () => {
    const noActions = compileJevGraph(
      { blocks: [choiceQuestion()], edges: [] },
      META,
    );
    expect(noActions.issues).toEqual([]);
    expect(noActions.runIssues).toContain('至少需要一个动作积木');

    const orphanNoul = compileJevGraph(
      { blocks: [noulQuestion(), action()], edges: [] },
      META,
    );
    expect(orphanNoul.issues).toEqual([]);
    expect(orphanNoul.runIssues.some((issue) => issue.includes('还没有连接到停止积木'))).toBe(true);
  });

  it('编译后的文档能反编译回同样的积木图，再编译结果一致', () => {
    const graph: JevGraph = {
      blocks: [choiceQuestion(), noulQuestion(), action({ targetKind: 'answer' }), stopBlock()],
      edges: [edge('jq_what', 'ja_go', 'target'), edge('jq_stop', 'js_stop', 'stop')],
    };
    const compiled = compileJevGraph(graph, META);

    const parsed = parseJevAutomation(compiled.automation);
    expect(parsed.meta).toEqual(META);
    const again = compileJevGraph(parsed.graph, parsed.meta);
    expect(again.issues).toEqual([]);
    expect(again.automation).toEqual(compiled.automation);
  });

  it('坏文件/空配置降级为默认头部 + 空图，不抛异常', () => {
    expect(parseJevAutomation(null)).toEqual({
      meta: {
        goal: '',
        recognizers: [],
        intervalMs: 800,
        confidence: 0.55,
        maxSteps: 200,
      },
      graph: { blocks: [], edges: [] },
    });
    const parsed = parseJevAutomation({ version: 1, questions: 'bad', actions: [null, 3] });
    expect(parsed.graph.blocks).toEqual([]);
    expect(parsed.graph.edges).toEqual([]);
  });

  it('palette 默认积木可以直接编译（等待 / 点击 / 停止模板）', () => {
    const tap = createJevBlock('tap');
    const wait = createJevBlock('wait');
    const stop = createJevBlock('stop');
    const { issues } = compileJevGraph({ blocks: [tap, wait, stop], edges: [] }, META);
    // 停止积木没接「是/否」问题 → 硬问题；其它模板本身合法
    expect(issues.filter((issue) => !issue.startsWith('停止条件'))).toEqual([]);
  });
});
