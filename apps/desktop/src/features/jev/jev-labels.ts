/** Jev 积木的界面文案：类型名、端口摘要和 palette 分组。 */
import type {
  JevActionBlock,
  JevActionKind,
  JevBlock,
  JevBlockPreset,
  JevDirectionKind,
  JevFromKind,
  JevQuestionBlock,
  JevQuestionMode,
  JevStopBlock,
  JevTargetKind,
  JevToKind,
} from '@/lib/jev/jev-compile';
import type { JevSwipeDirection } from '@/lib/jev/types';

export const JEV_QUESTION_MODE_LABELS: Readonly<Record<JevQuestionMode, string>> = {
  choice: '问 AI（多选一）',
  noul: '是/否',
};

export const JEV_ACTION_KIND_LABELS: Readonly<Record<JevActionKind, string>> = {
  tap: '点击',
  swipe: '滑动',
  wait: '等待',
};

export const JEV_TARGET_KIND_LABELS: Readonly<Record<JevTargetKind, string>> = {
  'fixed-label': '识别器',
  'fixed-point': '坐标',
  answer: '问题答案',
};

export const JEV_DIRECTION_KIND_LABELS: Readonly<Record<JevDirectionKind, string>> = {
  fixed: '固定方向',
  answer: '问题答案',
};

export const JEV_FROM_KIND_LABELS: Readonly<Record<JevFromKind, string>> = {
  center: '屏幕中心',
  'fixed-point': '固定坐标',
  answer: '问题答案',
};

export const JEV_TO_KIND_LABELS: Readonly<Record<JevToKind, string>> = {
  none: '不使用',
  'fixed-point': '固定坐标',
  answer: '问题答案',
};

export const JEV_SWIPE_DIRECTION_LABELS: Readonly<Record<JevSwipeDirection, string>> = {
  up: '上',
  down: '下',
  left: '左',
  right: '右',
};

/** 引擎 `jev_*` 事件 → 决策日志里的短标签。 */
export const JEV_EVENT_LABELS: Readonly<Record<string, string>> = {
  jev_started: '开始',
  jev_decision: '决策',
  jev_answer: '回答',
  jev_action: '动作',
  jev_stopped: '停止',
};

export const JEV_EVENT_TYPES: ReadonlySet<string> = new Set(Object.keys(JEV_EVENT_LABELS));

export const JEV_PALETTE_GROUPS: ReadonlyArray<{
  readonly label: string;
  readonly items: ReadonlyArray<{ readonly preset: JevBlockPreset; readonly label: string }>;
}> = [
  {
    label: '问题',
    items: [
      { preset: 'choice-question', label: '选择题' },
      { preset: 'noul-question', label: '是/否判断' },
    ],
  },
  {
    label: '动作',
    items: [
      { preset: 'tap', label: '点击' },
      { preset: 'swipe', label: '滑动' },
      { preset: 'wait', label: '等待' },
    ],
  },
  {
    label: '停止',
    items: [{ preset: 'stop', label: '停止条件' }],
  },
];

export function jevBlockTitle(block: JevBlock): string {
  if (block.kind === 'question') {
    return block.instructions.trim() || JEV_QUESTION_MODE_LABELS[block.mode];
  }
  if (block.kind === 'action') {
    return block.label.trim() || JEV_ACTION_KIND_LABELS[block.actionKind];
  }
  return '结束条件';
}

export function jevBlockSubtitle(block: JevBlock): string {
  if (block.kind === 'question') {
    return JEV_QUESTION_MODE_LABELS[block.mode];
  }
  if (block.kind === 'action') {
    return JEV_ACTION_KIND_LABELS[block.actionKind];
  }
  return '停止';
}

export function jevQuestionSummary(block: JevQuestionBlock): string {
  if (block.mode === 'noul') {
    return '';
  }
  if (block.optionsKind === 'elements') {
    return '画面元素';
  }
  const labels = block.options.map((option) => option.label.trim() || option.value.trim()).filter(Boolean);
  return labels.join(' / ');
}

export function jevActionSummary(block: JevActionBlock): string {
  if (block.actionKind === 'wait') {
    return `${block.ms} 毫秒`;
  }
  if (block.actionKind === 'swipe') {
    const direction =
      block.directionKind === 'answer'
        ? '方向来自问题答案'
        : `方向 ${JEV_SWIPE_DIRECTION_LABELS[block.direction]}`;
    if (block.fromKind === 'answer') {
      return `起点来自问题答案 · ${direction}`;
    }
    if (block.fromKind === 'fixed-point') {
      return `起点 ${block.fromX.toFixed(2)}, ${block.fromY.toFixed(2)} · ${direction}`;
    }
    return `从中心 · ${direction}`;
  }
  if (block.targetKind === 'fixed-label') {
    return block.targetLabel.trim() || '未选识别器';
  }
  if (block.targetKind === 'fixed-point') {
    return `坐标 ${block.x.toFixed(2)}, ${block.y.toFixed(2)}`;
  }
  return '目标来自问题答案';
}

export function jevStopSummary(block: JevStopBlock): string {
  return `概率 ≥ ${block.threshold.toFixed(2)}`;
}

/** 节点卡第二行的端口摘要。 */
export function jevBlockSummary(block: JevBlock): string {
  if (block.kind === 'question') {
    return jevQuestionSummary(block);
  }
  if (block.kind === 'action') {
    return jevActionSummary(block);
  }
  return jevStopSummary(block);
}
