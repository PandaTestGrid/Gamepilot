/** One vision conversation, two decoding policies. No Agent tools and no device RPCs. */
import { chatOnce } from './ai-chat-once';
import { VisionMemory, VISION_SHARED_SYSTEM_PROMPT } from './vision-memory';
import { ActionLineParser, isScreenActionAllowedOnPartial, parseScreenActionLine, sayActionLine, type ScreenAction } from './action-language';
import type { FastInput, FastOutcome, ReviewInput } from './http-automation';
import type { DualBrainDecision } from './dual-brain-prompt';
import type { DevicePlatform } from './live-device-tools';
import type { HistoryRecorder } from './history-archive';
import type { AutomationHistoryFrame } from '@/lib/rpc';

interface Model { baseUrl: string; apiKey: string; model: string }
export interface ActionDialogueOptions {
  readonly history?: HistoryRecorder;
  readonly contextTokens?: number;
  readonly prefillSignal?: AbortSignal;
  readonly prefill?: boolean;
}
function assertLive(signal: AbortSignal): void {
  if (signal.aborted) throw new DOMException('当前请求已停止', 'AbortError');
}

const TIMESTAMP_PREFIX = /^\[\d{4}-\d{2}-\d{2}[T ][^\]]+\]\s*/;
const reviewObject = (value: unknown): Record<string, unknown> | null => (
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
);

function extractReview(raw: string): Record<string, unknown> {
  const text = raw.trim().replace(TIMESTAMP_PREFIX, '').trim();
  const candidates: string[] = [];
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) candidates.push(fenced[1].trim());
  candidates.push(text);
  const first = text.indexOf('{');
  const last = text.lastIndexOf('}');
  if (first >= 0 && last > first) candidates.push(text.slice(first, last + 1));
  for (const candidate of candidates) {
    try {
      const value: unknown = JSON.parse(candidate);
      const object = Array.isArray(value)
        ? [...(value as readonly unknown[])].reverse().map(reviewObject).find((item): item is Record<string, unknown> => item !== null)
        : reviewObject(value);
      if (object) return object;
    } catch { /* try the next candidate */ }
  }
  throw new Error('验收结果不是对象');
}

function parseReview(raw: string): { complete: boolean; resume: boolean; plan: string } {
  const record = extractReview(raw);
  // Extra metadata from the model is harmless; only the three contract fields matter.
  const complete = record.task_completed;
  const resume = record.should_continue;
  const rawPlan = record.next_action_plan;
  if (typeof complete !== 'boolean' || typeof resume !== 'boolean'
    || (rawPlan !== undefined && rawPlan !== null && typeof rawPlan !== 'string')) {
    throw new Error('验收结果不完整或互相矛盾');
  }
  const plan = typeof rawPlan === 'string' ? rawPlan.trim() : '';
  if ((complete && resume) || (resume && !plan)) throw new Error('验收结果不完整或互相矛盾');
  return { complete, resume, plan };
}

const FORMAT_ERROR = /^不支持的 (?:动作格式|命令：)/;
const FORMAT_FALLBACK_SPEECH = '我这边回复格式出了点问题，请再说一次。';

/** Recover a fast reply whose raw text was not a valid command line. */
function recoverFastSpeech(raw: string): string | null {
  let text = raw.trim().replace(/^\[\d{4}-\d{2}-\d{2}[T ][^\]]+\]\s*/gm, '');
  if (!text) return null;
  text = text.replace(/^```(?:json|say|text)?\s*/i, '').replace(/\s*```$/, '').trim();
  if (!text) return null;
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      for (const key of ['say', 'text', 'reply', 'message', 'answer', 'content']) {
        const candidate = (value as Record<string, unknown>)[key];
        if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
      }
    }
  } catch { /* not JSON */ }
  if (/^<\|/.test(text) || text.startsWith('{') || text.startsWith('[')) return FORMAT_FALLBACK_SPEECH;
  return text;
}

export class ActionDialogue {
  private readonly memory: VisionMemory;
  private readonly endpoint: Model;
  private readonly history?: HistoryRecorder;
  private readonly prefillSignal?: AbortSignal;
  private readonly prefillEnabled: boolean;
  private prefillEpoch = -1;
  private prefilling = false;
  private prefillController?: AbortController;
  private lastAlert = '';
  private watchGoal = '';
  private watchArmed = false;
  constructor(model: Model, platform: DevicePlatform, options: ActionDialogueOptions = {}) {
    this.endpoint = { baseUrl: model.baseUrl, apiKey: model.apiKey, model: model.model };
    this.history = options.history;
    this.prefillSignal = options.prefillSignal;
    this.prefillEnabled = options.prefill === true;
    const contextTokens = options.contextTokens && Number.isFinite(options.contextTokens) && options.contextTokens >= 8192
      ? Math.floor(options.contextTokens)
      : undefined;
    this.memory = new VisionMemory({
      ...(contextTokens ? { maxTokens: contextTokens } : {}),
      reserveOutputTokens: 6144, maxArchivedTurns: 60, systemPrompt: [
        VISION_SHARED_SYSTEM_PROMPT, `目标设备：${platform}。只在这个设备上操作。`,
        '列表滚动使用 scroll X Y DX DY，向下浏览时 DY 为正。双击使用 double_click X Y。',
        platform === 'android' ? '打开已安装应用可用 open_app "应用名称"。' : '启动应用请从设备上实际可见的入口进入。',
        '语音片段只允许可逆准备。监看时仅在用户交代的条件出现后响应，无关变化只输出 noop。观察条件尚未满足时先告诉用户已开始关注，然后结束本轮，等画面变化。',
        '需要核对本次会话较早的信息时，复核计划可单独填写 recall_history last 5m、recall_history turns 1-3 或 recall_history seq 2-6。其他计划写成给下一轮的具体步骤。',
      ].join('\n'),
    });
  }

  private schedulePrefill(): void {
    if (!this.prefillEnabled || this.prefilling || this.prefillSignal?.aborted) return;
    const stats = this.memory.stats();
    if (!stats.needsPrefill || stats.prefixEpoch === this.prefillEpoch) return;
    const epoch = stats.prefixEpoch;
    const messages = this.memory.messages();
    this.prefillEpoch = epoch;
    this.prefilling = true;
    const controller = new AbortController();
    this.prefillController = controller;
    const onStop = (): void => controller.abort();
    this.prefillSignal?.addEventListener('abort', onStop, { once: true });
    void (async () => {
      try {
        if (this.prefillSignal?.aborted) return;
        await chatOnce({ ...this.endpoint, messages, automationMode: 'prefill' }, { signal: controller.signal, timeoutMs: 60_000 });
        const now = this.memory.stats();
        if (now.prefixEpoch === epoch && now.needsPrefill) this.memory.markPrefilled();
      } catch {
        // Cache warm-up is best effort. A stale/absent prefix must not affect the active goal.
      } finally {
        this.prefillSignal?.removeEventListener('abort', onStop);
        if (this.prefillController === controller) this.prefillController = undefined;
        this.prefilling = false;
        if (this.memory.stats().needsPrefill && this.memory.stats().prefixEpoch !== this.prefillEpoch) this.schedulePrefill();
      }
    })();
  }

  private fastLog(goal: string, note?: string): string {
    return `目标：${goal}${note ? `；${note}` : ''}`;
  }

  async fast(input: FastInput): Promise<FastOutcome> {
    const { signal, goal, source, step = 1 } = input;
    if (source === 'request' && step === 1) {
      this.prefillController?.abort();
      this.lastAlert = '';
      this.watchGoal = goal;
      this.watchArmed = /监|观察|盯|留意|注意|等|当|如果|一旦|看到|出现|持续|一直|帮我玩|自动|完成后|好了|结束|提醒|通知|告诉我|watch|when|until|monitor|notify|after/i.test(goal);
    }
    const temporary = source === 'partial' || source === 'watch';
    const frames = input.frames ?? [input.frame];
    const request = ['[MODE: FAST_ACTION]', new Date().toISOString(),
      source === 'partial' ? `用户尚未说完：${goal}。不明确就 noop，不得提交、输入或点击。` :
        source === 'watch' ? `监看事件（${this.watchArmed ? this.watchGoal : '无未完成的操作目标'}）：${input.note ?? ''}。只根据仍未兑现的用户要求处理，不重复已完成目标，其他情况 noop。` :
          `当前用户目标：${goal}。第 ${step} 轮。${input.note ?? ''}`,
      '返回界面操作。pen/marker/circle/ellipse/label/clear 是零点击覆盖层标注（不改变界面），可连续输出多行，不算界面操作；其他界面动作一次一条。回答用 say，结束用 done。只输出动作命令行；不要输出 JSON、数组、时间戳前缀、代码块、分析或计划文字。',
    ].join('\n');
    if (!temporary) {
      this.memory.appendUser(request, frames);
      this.history?.append({ kind: 'fast_user', text: this.fastLog(goal, input.note), frames });
    }
    if (this.memory.stats().overBudget) throw new Error('当前上下文超过视觉模型的输入预算');
    const messages = temporary ? this.memory.ephemeralUser(request, frames) : this.memory.messages();
    // Conversational fast replies may omit say quoting; fall back to speech instead of failing.
    const parser = new ActionLineParser({ fallbackSpeech: true });
    const accepted: string[] = [];
    let terminal = false;
    let seenDelta = false;
    let inkEmitted = false;
    let result: Promise<FastOutcome> | undefined;
    let spoken = '';
    let rawStream = '';
    const consume = (action: ScreenAction): void => {
      assertLive(signal);
      if (terminal) return;
      if (source === 'partial' && !isScreenActionAllowedOnPartial(action, goal, { allowClick: true })) return;
      if (action.kind === 'ink') {
        // Overlay marks are zero-click and may be streamed several in one turn before say/done.
        accepted.push(action.raw);
        inkEmitted = true;
        input.ink?.(action.instruction);
        return;
      }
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
          rawStream += content;
          for (const action of parser.feed(content)) consume(action);
        },
      });
      assertLive(signal);
      if (!seenDelta && response.content) {
        rawStream = response.content;
        for (const action of parser.feed(response.content)) consume(action);
      }
      if (!terminal) for (const action of parser.flush()) consume(action);
      const outcome = await (result ?? Promise.resolve<FastOutcome>(
        spoken ? { kind: 'answer', text: spoken } : inkEmitted ? { kind: 'done', text: '' } : { kind: 'noop', text: '' },
      ));
      assertLive(signal);
      const raw = accepted.join('\n') || 'noop';
      if (!temporary || spoken || outcome.kind === 'action') {
        if (temporary) {
          this.memory.appendUser(request, frames);
          this.history?.append({ kind: source === 'partial' ? 'partial_user' : 'watch_user', text: this.fastLog(goal, input.note), frames });
          this.history?.append({ kind: 'fast_assistant', text: raw });
        } else {
          this.history?.append({ kind: 'fast_assistant', text: raw });
        }
        this.memory.appendAssistant(raw);
        this.schedulePrefill();
      }
      return outcome;
    } catch (error) {
      // Preserve an action already dispatched, even if the provider disconnects before stream framing ends.
      if (result) await result.catch(() => undefined);
      assertLive(signal);
      const message = error instanceof Error ? error.message : String(error);
      // Fast replies sometimes arrive as JSON/markup/prose that is not a command line. Keep
      // the spoken reply and record the raw output instead of surfacing a parse error.
      if (accepted.length === 0 && !result && FORMAT_ERROR.test(message)) {
        const speech = recoverFastSpeech(rawStream);
        if (speech) {
          const raw = sayActionLine(speech);
          input.say?.(speech);
          const diagnostic = rawStream.trim() ? `${raw}\n# 原始输出：${rawStream.trim().slice(0, 2000)}` : raw;
          if (temporary) {
            this.memory.appendUser(request, frames);
            this.history?.append({ kind: source === 'partial' ? 'partial_user' : 'watch_user', text: this.fastLog(goal, input.note), frames });
            this.history?.append({ kind: 'fast_assistant', text: diagnostic });
          } else {
            this.memory.appendAssistant(raw);
            this.history?.append({ kind: 'fast_assistant', text: diagnostic });
            this.schedulePrefill();
          }
          return { kind: 'answer', text: speech };
        }
      }
      if (!temporary) {
        this.memory.appendAssistant(`${accepted.join('\n')}\n# 本轮输出异常`);
        const diagnostic = rawStream.trim() ? `\n# 原始输出：${rawStream.trim().slice(0, 2000)}` : '';
        this.history?.append({ kind: 'fast_assistant', text: `${accepted.join('\n') || 'noop'}\n# 本轮输出异常${diagnostic}` });
        this.schedulePrefill();
      }
      throw error;
    }
  }

  private async recall(query: string, signal: AbortSignal): Promise<{ frames: readonly AutomationHistoryFrame[]; text: string }> {
    if (this.history) {
      try {
        const recalled = await this.history.recall(query);
        assertLive(signal);
        return recalled;
      } catch {
        // Older engines or an unavailable history directory fall back to the resident window.
      }
    }
    assertLive(signal);
    const recalled = this.memory.recall(query);
    return {
      frames: recalled.frames.map((item) => ({
        dataUrl: item.dataUrl,
        index: item.index ?? -1,
        ts: item.ts ?? 0,
        ...(item.width !== undefined ? { width: item.width } : {}),
        ...(item.height !== undefined ? { height: item.height } : {}),
      })),
      text: recalled.text,
    };
  }

  async review(input: ReviewInput): Promise<DualBrainDecision> {
    const { goal, signal, frame, note, step } = input;
    const evidence = input.timeline.slice(input.timeline.findLastIndex((entry) => entry.kind === 'user') + 1).filter((entry) => entry.kind === 'tool_result').slice(-12).map(({ at, text }) => `${at} ${text.slice(0, 400)}`);
    const reviewLog = `目标：${goal}；轮次：${step ?? 1}${note ? `；${note}` : ''}`;
    this.memory.appendUser(`[MODE: LOW_THINK_REFLECT]\n目标：${goal}\n轮次：${step ?? 1}\n${note ?? ''}\n设备反馈：${evidence.join('\n')}\n核对所有要求，返回约定的三个 JSON 字段。`, [frame]);
    this.history?.append({ kind: 'reflect_user', text: reviewLog, frames: [frame] });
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
      let parsed: { complete: boolean; resume: boolean; plan: string };
      try {
        parsed = parseReview(raw);
      } catch (error) {
        // A slow brain that answers in plain prose still gives a usable next-step hint;
        // only malformed JSON-shaped replies are treated as contract errors.
        const plain = raw.trim();
        if (!plain || /[{[]/.test(plain)) throw error;
        parsed = { complete: false, resume: true, plan: plain.slice(0, 800) };
      }
      const { complete, resume, plan } = parsed;
      this.memory.appendAssistant(raw);
      this.history?.append({ kind: 'reflect_assistant', text: raw });
      this.schedulePrefill();
      if (resume && /^recall_history\s/.test(plan)) {
        const recalled = await this.recall(plan, signal);
        const recallText = `[MODE: LOW_THINK_REFLECT]\n目标：${goal}\n以下仅为本次会话的历史证据：\n${recalled.text}`;
        this.memory.appendUser(recallText, recalled.frames);
        this.history?.append({ kind: 'reflect_user', text: `历史回看 ${plan}\n${recalled.text}`, frames: recalled.frames });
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
