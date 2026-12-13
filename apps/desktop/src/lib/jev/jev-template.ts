/**
 * 消消乐模板：两个「选格子」问题 + 一个「从起点滑到终点」动作。
 *
 * 不绑定任何具体识别器名字：载入时把当前工作流的识别器全部勾上，玩家再取消
 * 非棋盘元素（分数、步数、关卡标题等）。棋盘元素的位置由 YOLO 检测给出。
 */
import type { JevActionBlock, JevGraph, JevMeta, JevQuestionBlock } from './jev-compile';

const FROM_INSTRUCTIONS =
  '选第一个格子：优先选能和相邻同色小动物形成三连/四连/五连的格子；只选小动物，不要选草地或空格。';
const TO_INSTRUCTIONS =
  '选第二个格子：必须与第一个格子相邻（上下左右约一格距离）且同色；找不到同色时选一个相邻的任意小动物；不能与第一个格子相同。';

function fromQuestion(): JevQuestionBlock {
  return {
    id: 'jq_from',
    kind: 'question',
    mode: 'choice',
    instructions: FROM_INSTRUCTIONS,
    optionsKind: 'elements',
    options: [],
  };
}

function toQuestion(): JevQuestionBlock {
  return {
    id: 'jq_to',
    kind: 'question',
    mode: 'choice',
    instructions: TO_INSTRUCTIONS,
    optionsKind: 'elements',
    options: [],
  };
}

function swapAction(): JevActionBlock {
  return {
    id: 'ja_swap',
    kind: 'action',
    actionKind: 'swipe',
    label: '交换两个格子',
    targetKind: 'fixed-point',
    targetLabel: '',
    x: 0.5,
    y: 0.5,
    directionKind: 'fixed',
    direction: 'right',
    fromKind: 'answer',
    fromX: 0.5,
    fromY: 0.5,
    toKind: 'answer',
    toX: 0.5,
    toY: 0.5,
    ms: 300,
  };
}

export function match3Template(recognizers: readonly string[]): { meta: JevMeta; graph: JevGraph } {
  return {
    meta: {
      goal: '消消乐：每次交换两个相邻的小动物，优先制造三连/四连/五连；不要交换后无法消除的格子。',
      recognizers: [...recognizers],
      intervalMs: 1200,
      confidence: 0.6,
      maxSteps: 40,
    },
    graph: {
      blocks: [fromQuestion(), toQuestion(), swapAction()],
      edges: [
        { id: 'edge_jq_from_ja_swap_from', source: 'jq_from', target: 'ja_swap', sourceHandle: 'answer', targetHandle: 'from' },
        { id: 'edge_jq_to_ja_swap_to', source: 'jq_to', target: 'ja_swap', sourceHandle: 'answer', targetHandle: 'to' },
      ],
    },
  };
}

/**
 * 最小可运行模板：问一个「选哪个元素」+ 点击它的答案。
 *
 * 空画布的引导用：两块积木、一条「答案 → 点击目标」的线，能直接理解
 * 「问题给模型选，动作拿答案去点」这件事；识别器由当前工作流里可用的填。
 */
export function minimalTemplate(recognizers: readonly string[]): { meta: JevMeta; graph: JevGraph } {
  return {
    meta: {
      goal: '',
      recognizers: [...recognizers],
      intervalMs: 800,
      confidence: 0.55,
      maxSteps: 200,
    },
    graph: {
      blocks: [
        {
          id: 'jq_pick',
          kind: 'question',
          mode: 'choice',
          instructions: '选一个要操作的元素。',
          optionsKind: 'elements',
          options: [],
        },
        {
          id: 'ja_tap',
          kind: 'action',
          actionKind: 'tap',
          label: '点击目标',
          targetKind: 'answer',
          targetLabel: '',
          x: 0.5,
          y: 0.5,
          directionKind: 'fixed',
          direction: 'right',
          fromKind: 'answer',
          fromX: 0.5,
          fromY: 0.5,
          toKind: 'answer',
          toX: 0.5,
          toY: 0.5,
          ms: 300,
        },
      ],
      edges: [
        { id: 'edge_jq_pick_ja_tap_target', source: 'jq_pick', target: 'ja_tap', sourceHandle: 'answer', targetHandle: 'target' },
      ],
    },
  };
}
