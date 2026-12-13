/**
 * Jev 自动化配置的数据模型（**内部格式**，玩家在积木编辑器里拼，不直接编辑）。
 *
 * 运行时把它翻译成 TypeSafe System One 的 `{ model, state, questions }`：
 * - `recognizers` 决定每轮把哪些识别结果放进 state.elements；
 * - `questions` 里 choice/noul 就是发给 Jev 的问题；
 * - `actions` 是玩家配的「手脚」，动作参数可以绑定到某个问题的答案；
 * - `stop` 绑定一个 noul 问题，概率超过阈值就停。
 */

export type JevQuestionType = 'choice' | 'noul';

export interface JevChoiceOption {
  readonly value: string;
  readonly label: string;
}

export interface JevQuestionChoice {
  readonly id: string;
  readonly type: 'choice';
  readonly instructions: string;
  /** 卡片上的说明（原样落盘，引擎不参与决策） */
  readonly description?: string;
  /** 选项来源：固定列表 / 当前画面元素 / 动作卡（由引擎运行时展开） */
  readonly options: { readonly kind: 'fixed'; readonly items: readonly JevChoiceOption[] } | { readonly kind: 'elements' };
}

export interface JevQuestionNoul {
  readonly id: string;
  readonly type: 'noul';
  readonly instructions: string;
  readonly description?: string;
}

export type JevQuestion = JevQuestionChoice | JevQuestionNoul;

export type JevSwipeDirection = 'up' | 'down' | 'left' | 'right';

export type JevTargetRef =
  | { readonly kind: 'fixed-label'; readonly label: string }
  | { readonly kind: 'fixed-point'; readonly x: number; readonly y: number }
  | { readonly kind: 'answer'; readonly questionId: string };

export type JevDirectionRef =
  | { readonly kind: 'fixed'; readonly value: JevSwipeDirection }
  | { readonly kind: 'answer'; readonly questionId: string };

export interface JevActionTap {
  readonly id: string;
  readonly label: string;
  readonly kind: 'tap';
  readonly target: JevTargetRef;
  readonly description?: string;
}

export interface JevActionSwipe {
  readonly id: string;
  readonly label: string;
  readonly kind: 'swipe';
  readonly direction: JevDirectionRef;
  /** 起点，缺省屏幕中心 */
  readonly from?: JevTargetRef;
  readonly description?: string;
}

export interface JevActionWait {
  readonly id: string;
  readonly label: string;
  readonly kind: 'wait';
  readonly ms: number;
  readonly description?: string;
}

export type JevAction = JevActionTap | JevActionSwipe | JevActionWait;

export interface JevStopCondition {
  readonly questionId: string;
  /** noul 概率 ≥ threshold 就停 */
  readonly threshold: number;
  readonly description?: string;
}

export interface JevAutomation {
  readonly version: 1;
  readonly goal: string;
  /** 参与 state.elements 的识别器 label */
  readonly recognizers: readonly string[];
  /** 两次决策之间的最小间隔（ms） */
  readonly intervalMs: number;
  /** choice 答案的置信度下限，低于它就不执行动作 */
  readonly confidence: number;
  readonly maxSteps: number;
  readonly actions: readonly JevAction[];
  readonly questions: readonly JevQuestion[];
  readonly stop?: JevStopCondition;
}

export const DEFAULT_JEV_AUTOMATION: JevAutomation = {
  version: 1,
  goal: '',
  recognizers: [],
  intervalMs: 800,
  confidence: 0.55,
  maxSteps: 200,
  actions: [],
  questions: [],
};

/** Jev 服务配置：只在设置里存本机，运行时随请求传给引擎。 */
export interface JevProviderConfig {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
}

export interface JevRunStatus {
  readonly running: boolean;
  readonly workflowRoot: string;
  readonly runId: string | null;
  readonly status: string;
  readonly step?: number;
  readonly error?: string | null;
}
