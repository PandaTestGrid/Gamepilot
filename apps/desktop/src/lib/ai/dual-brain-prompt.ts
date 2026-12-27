/** Slow-brain (System 2) timeline, prompt, and strict decision parsing. */
import type { AiChatMessageParam } from '@/lib/rpc';

export type DualBrainTimelineKind = 'user' | 'assistant' | 'tool_call' | 'tool_result' | 'slow' | 'system';
export type DualBrainDecisionKind = 'plan' | 'verify' | 'complete' | 'none';

export interface DualBrainTimelineEntry {
  readonly at: number;
  readonly kind: DualBrainTimelineKind;
  readonly text: string;
}

export interface DualBrainDecision {
  readonly decision: DualBrainDecisionKind;
  readonly taskCompleted: boolean;
  readonly nextStep: string;
  readonly reason: string;
}

const KIND_LABEL: Readonly<Record<DualBrainTimelineKind, string>> = {
  user: '用户',
  assistant: '快脑回复',
  tool_call: '快脑动作',
  tool_result: '动作结果',
  slow: '慢脑',
  system: '系统',
};

const DUAL_BRAIN_SYSTEM_PROMPT =
  '你是 GamePilot 实时双脑的后台慢脑（System 2）。快脑是实时音视频模型，正在直接操作设备；你只做后台规划和验收，不直接操作设备。\n' +
  '你会收到用户最新目标、触发类型、最近事件时间线和当前截图。请用尽量少的思考给出对快脑最有用的一条下一步建议。\n' +
  '只输出一个 JSON 对象，不要 Markdown 或代码块，字段固定为：\n' +
  '{"decision":"plan|verify|complete|none","task_completed":false,"next_step":"给快脑的一句简短可执行建议","reason":"简短判断依据"}\n' +
  '规则：\n' +
  '1. 闲聊、无需补充、或信息不足且不应操作：decision="none"，next_step=""。\n' +
  '2. 需要继续并给出下一步：decision="verify"（动作后复核）或 "plan"（预规划），next_step 写建议。\n' +
  '3. 能从截图确认用户目标已完成：decision="complete"，task_completed=true，next_step=""。\n' +
  '4. 快脑说完成不算完成，必须核对当前截图；不确定就建议先看画面或向用户确认。\n' +
  '5. 不编造未看见的界面内容；不要求快脑朗读这条提示；不要直接操作设备。';

function truncate(text: string, max: number): string {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  return cleaned.length > max ? `${cleaned.slice(0, max - 1)}…` : cleaned;
}

export function formatTimeline(
  entries: readonly DualBrainTimelineEntry[],
  limit = 18,
): string {
  const recent = entries.slice(-limit);
  if (!recent.length) return '（无）';
  const base = recent[0]!.at;
  return recent
    .map((entry) => {
      const seconds = Math.max(0, (entry.at - base) / 1000).toFixed(1);
      return `[+${seconds}s] ${KIND_LABEL[entry.kind]}：${truncate(entry.text, 320)}`;
    })
    .join('\n');
}

export function buildSlowBrainMessages(options: {
  readonly goal: string;
  readonly trigger: 'plan' | 'verify';
  readonly timeline: readonly DualBrainTimelineEntry[];
  readonly frameDataUrl: string;
}): AiChatMessageParam[] {
  const userText = [
    `当前目标：${options.goal.trim() || '（尚未明确）'}`,
    `触发类型：${options.trigger === 'verify' ? '动作后复核/下一步规划' : '预规划'}`,
    '最近事件时间线：',
    formatTimeline(options.timeline),
    '请结合当前截图，返回上述 JSON。',
  ].join('\n');
  return [
    { role: 'system', content: DUAL_BRAIN_SYSTEM_PROMPT },
    {
      role: 'user',
      content: [
        { type: 'text', text: userText },
        { type: 'image_url', image_url: { url: options.frameDataUrl } },
      ],
    },
  ];
}

export function formatSlowBrainNotice(result: DualBrainDecision): string {
  const head = result.decision === 'plan' ? '慢脑预规划' : '慢脑复核';
  const reason = result.reason.trim();
  return `${head}：${result.nextStep.trim()}${reason ? `\n依据：${truncate(reason, 240)}` : ''}`;
}

function jsonObjectFromText(raw: string): string {
  const fenced = raw.replace(/```(?:json)?/gi, '').trim();
  const start = fenced.indexOf('{');
  const end = fenced.lastIndexOf('}');
  if (start < 0 || end <= start) {
    throw new Error('慢脑输出不是 JSON 对象');
  }
  return fenced.slice(start, end + 1);
}

export function parseSlowBrainResult(raw: string): DualBrainDecision {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonObjectFromText(raw));
  } catch (error) {
    const message = error instanceof Error ? `慢脑输出解析失败：${error.message}` : '慢脑输出解析失败';
    throw new Error(message, { cause: error });
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('慢脑输出不是 JSON 对象');
  }
  const record = parsed as Record<string, unknown>;
  const decision = record.decision;
  if (decision !== 'plan' && decision !== 'verify' && decision !== 'complete' && decision !== 'none') {
    throw new Error('慢脑输出的 decision 无效');
  }
  const nextStep = typeof record.next_step === 'string'
    ? record.next_step.trim()
    : typeof record.nextStep === 'string'
      ? record.nextStep.trim()
      : '';
  const reason = typeof record.reason === 'string' ? record.reason.trim() : '';
  const taskCompleted = record.task_completed === true || record.taskCompleted === true;
  if ((decision === 'plan' || decision === 'verify') && !nextStep) {
    throw new Error('慢脑输出缺少 next_step');
  }
  return {
    decision,
    taskCompleted: decision === 'complete' ? true : taskCompleted,
    nextStep,
    reason,
  };
}
