/** One vision conversation, two decoding policies. No Agent tools and no device RPCs. */
import { chatOnce } from './ai-chat-once';
import { VisionMemory, VISION_SHARED_SYSTEM_PROMPT } from './vision-memory';
import { ActionLineParser, isScreenActionAllowedOnPartial, parseScreenActionLine, type ScreenAction } from './action-language';
import type { FastInput, FastOutcome, ReviewInput } from './http-automation';
import type { DualBrainDecision } from './dual-brain-prompt';
import type { DevicePlatform } from './live-device-tools';

interface Model { baseUrl: string; apiKey: string; model: string }
function assertLive(signal: AbortSignal): void {
  if (signal.aborted) throw new DOMException('当前请求已停止', 'AbortError');
}

function parseReview(raw: string): { complete: boolean; resume: boolean; plan: string } {
  const value: unknown = JSON.parse(raw.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ''));
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 3) throw new Error('验收结果不是对象');
  const { task_completed: complete, should_continue: resume, next_action_plan: plan } = value as Record<string, unknown>;
  if (typeof complete !== 'boolean' || typeof resume !== 'boolean' || typeof plan !== 'string' || (complete && resume) || (resume && !plan.trim())) {
    throw new Error('验收结果不完整或互相矛盾');
  }
  return { complete, resume, plan: plan.trim() };
}

export class ActionDialogue {
  private readonly memory: VisionMemory;
  private readonly endpoint: Model;
  private lastAlert = '';
  private watchGoal = '';
  private watchArmed = false;
  constructor(model: Model, platform: DevicePlatform) {
    this.endpoint = { baseUrl: model.baseUrl, apiKey: model.apiKey, model: model.model };
    this.memory = new VisionMemory({ reserveOutputTokens: 6144, maxArchivedTurns: 60, systemPrompt: [
      VISION_SHARED_SYSTEM_PROMPT, `目标设备：${platform}。只在这个设备上操作。`,
      '列表滚动使用 scroll X Y DX DY，向下浏览时 DY 为正。双击使用 double_click X Y。',
      platform === 'android' ? '打开已安装应用可用 open_app "应用名称"。' : '启动应用请从设备上实际可见的入口进入。',
      '语音片段只允许可逆准备。监看时仅在用户交代的条件出现后响应，无关变化只输出 noop。观察条件尚未满足时先告诉用户已开始关注，然后结束本轮，等画面变化。',
      '需要核对本次会话较早的信息时，复核计划可单独填写 recall_history last 5m、recall_history turns 1-3 或 recall_history seq 2-6。其他计划写成给下一轮的具体步骤。',
    ].join('\n') });
  }

  async fast(input: FastInput): Promise<FastOutcome> {
    const { signal, goal, source, step = 1 } = input;
    if (source === 'request' && step === 1) {
      this.lastAlert = '';
      this.watchGoal = goal;
      this.watchArmed = /监|观察|等|当|如果|一旦|看到|出现|持续|一直|帮我玩|自动|watch|when|until|monitor/i.test(goal);
    }
    const temporary = source === 'partial' || source === 'watch';
    const frames = input.frames ?? [input.frame];
    const request = ['[MODE: FAST_ACTION]', new Date().toISOString(),
      source === 'partial' ? `用户尚未说完：${goal}。不明确就 noop，不得提交、输入或点击。` :
        source === 'watch' ? `监看事件（${this.watchArmed ? this.watchGoal : '无未完成的操作目标'}）：${input.note ?? ''}。只根据仍未兑现的用户要求处理，不重复已完成目标，其他情况 noop。` :
          `当前用户目标：${goal}。第 ${step} 轮。${input.note ?? ''}`,
      '返回一条界面操作。回答用 say，结束用 done。不要输出代码块。',
    ].join('\n');
    if (!temporary) this.memory.appendUser(request, frames);
    if (this.memory.stats().overBudget) throw new Error('当前上下文超过视觉模型的输入预算');
    const messages = temporary ? this.memory.ephemeralUser(request, frames) : this.memory.messages();
    const parser = new ActionLineParser();
    const accepted: string[] = [];
    let terminal = false;
    let seenDelta = false;
    let result: Promise<FastOutcome> | undefined;
    let spoken = '';
    const consume = (action: ScreenAction): void => {
      assertLive(signal);
      if (terminal) return;
      if (source === 'partial' && !isScreenActionAllowedOnPartial(action, goal)) return;
      if (action.kind === 'say') {
        if (source === 'watch' && action.text === this.lastAlert) { terminal = true; return; }
        if (source === 'watch') this.lastAlert = action.text;
        spoken = action.text;
        input.say?.(action.text);
        accepted.push(action.raw);
        if (temporary) terminal = true;
        return;
      }
      terminal = true;
      if (action.kind === 'tool') {
        if (source === 'watch' && (!this.watchArmed || goal !== this.watchGoal || !/点击|操作|帮我玩|自动|执行|打开|按下|tap|click|play|open/i.test(goal))) return;
        accepted.push(action.raw);
        result = input.execute(action.tool, action.argsJson).then((content) => ({ kind: 'action', tool: action.tool, content }));
        // The executor can reject before the stream closes. Attach the handler now, rethrow below.
        void result.catch(() => undefined);
      } else {
        accepted.push(action.raw);
        result = Promise.resolve(action.kind === 'wait' ? { kind: 'wait', text: '', ms: action.ms } : { kind: action.kind, text: action.text });
      }
    };
    try {
      const response = await chatOnce({ ...this.endpoint, automationMode: 'fast', messages, maxTokens: 768, reasoningEffort: 'off' }, {
        signal, onDelta: ({ content }) => {
          if (!content || terminal) return;
          seenDelta = true;
          for (const action of parser.feed(content)) consume(action);
        },
      });
      assertLive(signal);
      if (!seenDelta && response.content) for (const action of parser.feed(response.content)) consume(action);
      if (!terminal) for (const action of parser.flush()) consume(action);
      const outcome = await (result ?? Promise.resolve<FastOutcome>(spoken ? { kind: 'answer', text: spoken } : { kind: 'noop', text: '' }));
      assertLive(signal);
      if (!temporary || spoken || outcome.kind === 'action') {
        if (temporary) this.memory.appendUser(request, frames);
        this.memory.appendAssistant(accepted.join('\n') || 'noop');
      }
      return outcome;
    } catch (error) {
      // Preserve an action already dispatched, even if the provider disconnects before stream framing ends.
      if (result) await result.catch(() => undefined);
      assertLive(signal);
      if (!temporary) this.memory.appendAssistant(`${accepted.join('\n')}\n# 本轮输出异常`);
      throw error;
    }
  }

  async review(input: ReviewInput): Promise<DualBrainDecision> {
    const { goal, signal, frame, note, step } = input;
    const evidence = input.timeline.slice(input.timeline.findLastIndex((entry) => entry.kind === 'user') + 1).filter((entry) => entry.kind === 'tool_result').slice(-12).map(({ at, text }) => `${at} ${text.slice(0, 400)}`);
    this.memory.appendUser(`[MODE: LOW_THINK_REFLECT]\n目标：${goal}\n轮次：${step ?? 1}\n${note ?? ''}\n设备反馈：${evidence.join('\n')}\n核对所有要求，返回约定的三个 JSON 字段。`, [frame]);
    for (let round = 0; round <= 12; round++) {
      assertLive(signal);
      if (this.memory.stats().overBudget) throw new Error('无法在保留关键画面的情况下继续复核');
      const messages = this.memory.messages();
      let reply = await chatOnce({ ...this.endpoint, messages, automationMode: 'reflect', maxTokens: 6144, reasoningEffort: 'low' }, { signal });
      assertLive(signal);
      if (!reply.content?.trim()) {
        reply = await chatOnce({ ...this.endpoint, messages, automationMode: 'rescue', maxTokens: 512, reasoningEffort: 'off' }, { signal });
        assertLive(signal);
      }
      const raw = reply.content ?? '';
      const { complete, resume, plan } = parseReview(raw);
      this.memory.appendAssistant(raw);
      if (resume && /^recall_history\s/.test(plan)) {
        const recall = this.memory.recall(plan);
        this.memory.appendUser(`[MODE: LOW_THINK_REFLECT]\n目标：${goal}\n以下仅为本次会话的历史证据：\n${recall.text}`, recall.frames);
        continue;
      }
      if (complete) {
        const message = /^say\s/i.test(plan) ? parseScreenActionLine(plan.split('\n')[0]!) : null;
        return { decision: 'complete', taskCompleted: true, nextStep: '', reason: message?.kind === 'say' ? message.text : '' };
      }
      if (!resume || /^run_bash\b/i.test(plan)) return { decision: 'none', taskCompleted: false, nextStep: '', reason: /^run_bash\b/i.test(plan) ? '需要用户处理本机命令' : plan };
      return { decision: 'verify', taskCompleted: false, nextStep: plan, reason: '' };
    }
    throw new Error('历史回看次数已达上限');
  }
}
