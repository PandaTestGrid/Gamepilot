/** Device-independent HTTP scheduler. The next fast burst starts only after a verification decision. */
import type { DualBrainDecision, DualBrainTimelineEntry } from './dual-brain-prompt';
import type { ScreenWatch } from './screen-watch';
import type { AiInkInstruction } from '@/lib/voice/ai-ink';
import type { HistoryRecorder } from './history-archive';

export interface AutomationFrame { readonly dataUrl: string; readonly index: number; readonly ts: number }
export type AutomationPhase = 'listening' | 'thinking' | 'acting' | 'paused' | 'error';
export interface AutomationUpdate {
  readonly phase?: AutomationPhase;
  readonly activity?: string | null;
  readonly feedback?: string | null;
  readonly assistant?: string;
  readonly slow?: 'thinking' | DualBrainDecision;
}
export type FastOutcome =
  | { kind: 'action'; tool: string; content: string }
  | { kind: 'answer' | 'done' | 'noop' | 'escalate' | 'wait'; text: string; ms?: number };
interface Observation {
  goal: string; frame: AutomationFrame; timeline: readonly DualBrainTimelineEntry[]; signal: AbortSignal;
  step?: number; frames?: readonly AutomationFrame[]; note?: string;
}
export interface FastInput extends Observation {
  source?: 'request' | 'partial' | 'watch';
  execute: (tool: string, json: string) => Promise<string>;
  say?: (text: string) => void;
  ink?: (instruction: AiInkInstruction) => void;
}
export interface ReviewInput extends Observation { trigger: 'verify' }
export interface HttpAutomationDependencies {
  readonly capture: (signal: AbortSignal, after?: AutomationFrame) => Promise<AutomationFrame>;
  readonly fast: (input: FastInput) => Promise<FastOutcome>;
  readonly slow: (input: ReviewInput) => Promise<DualBrainDecision>;
  readonly execute: (tool: string, json: string, signal: AbortSignal) => Promise<{ content: string; after: AutomationFrame }>;
  readonly ink?: (instruction: AiInkInstruction) => void;
  readonly cancelActions: () => Promise<void>;
  readonly report: (update: AutomationUpdate) => void;
  readonly watch?: Pick<ScreenWatch, 'actionFinished' | 'userInput' | 'drain' | 'wait'>;
  readonly history?: HistoryRecorder;
  readonly maxActions?: number;
  readonly burstSteps?: number;
}

export function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new DOMException('已取消', 'AbortError'));
  return new Promise((resolve, reject) => {
    const abort = (): void => { clearTimeout(timer); reject(new DOMException('已取消', 'AbortError')); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, ms);
    signal.addEventListener('abort', abort, { once: true });
  });
}

function cycle(history: string[]): number {
  for (const length of [1, 2, 3]) {
    if (history.length >= 2 * length && history.slice(-length).every((v, i) => v === history[history.length - 2 * length + i])) return length;
  }
  return 0;
}

export class HttpAutomation {
  private current?: AbortController;
  private writer: Promise<unknown> = Promise.resolve();
  private release: Promise<void> = Promise.resolve();
  private goal = '';
  private timeline: DualBrainTimelineEntry[] = [];
  private after?: AutomationFrame;
  private closed = false;
  private paused = false;
  private source?: FastInput['source'];
  private speech = '';
  private liveSpeech = '';
  private previousPrep = '';
  private waitingForSpeech?: () => void;
  constructor(private readonly deps: HttpAutomationDependencies) {}

  private add(kind: DualBrainTimelineEntry['kind'], text: string): void {
    this.timeline.push({ at: Date.now(), kind, text: text.slice(0, 2000) });
    this.timeline = this.timeline.slice(-80);
  }
  private guard(signal: AbortSignal): void {
    if (this.closed || this.current?.signal !== signal || signal.aborted) throw new DOMException('已取消', 'AbortError');
  }
  get busy(): boolean { return !!this.current; }
  submit(text: string): Promise<void> {
    if (!text.trim()) return Promise.resolve();
    if (this.closed) return Promise.reject(new Error('自动化会话已关闭'));
    this.paused = false;
    this.speech = '';
    this.liveSpeech = '';
    this.goal = text.trim();
    this.add('user', this.goal);
    this.deps.watch?.userInput();
    return this.launch(this.goal, 'request').then(() => undefined);
  }
  /** Freeze dispatch while a sentence is changing; empty final ASR releases this gate. */
  speaking(text: string): void {
    if (this.source === 'partial' && this.speech !== text && this.current) this.cancel();
    if (!this.speech) this.previousPrep = '';
    this.speech = text || '…';
    this.liveSpeech = text;
    this.deps.watch?.userInput();
    if (this.source === 'watch') this.cancel();
  }
  speechEnded(): void {
    if (this.source === 'partial' && this.current) this.cancel();
    this.speech = '';
    this.liveSpeech = '';
    this.waitingForSpeech?.();
  }
  async partial(text: string): Promise<boolean> {
    if (this.closed || this.paused || !text.trim()) return false;
    if (this.current) { this.liveSpeech = text; this.add('system', `语音片段（未定稿）：${text}`); return false; }
    return this.launch(text, 'partial');
  }
  async observe(frame: AutomationFrame, ratio: number): Promise<boolean> {
    if (this.closed || this.paused || this.current || this.speech) return false;
    return this.launch(this.goal, 'watch', frame, `画面变化 ${(ratio * 100).toFixed(1)}%`);
  }
  pause(reason = '已暂停'): void {
    this.paused = true;
    this.cancel();
    this.deps.report({ phase: 'paused', activity: null, feedback: reason });
  }
  resume(): Promise<void> {
    return this.goal ? this.submit(this.goal) : Promise.reject(new Error('没有可继续的目标'));
  }
  cancel(): void {
    this.current?.abort();
    this.current = undefined;
    this.waitingForSpeech?.();
    this.release = Promise.all([this.release, this.deps.cancelActions()]).then(() => undefined);
    void this.release.catch(() => undefined);
  }
  async close(): Promise<void> {
    this.closed = true;
    this.cancel();
    await this.writer.catch(() => undefined);
    await this.release;
  }
  private async launch(goal: string, source: NonNullable<FastInput['source']>, initial?: AutomationFrame, note = ''): Promise<boolean> {
    if (source === 'request') this.cancel();
    const controller = new AbortController();
    this.current = controller;
    this.source = source;
    const { signal } = controller;
    try {
      await this.writer.catch(() => undefined);
      await this.release;
      this.guard(signal);
      return await this.run(goal, signal, source, initial, note);
    } catch (error) {
      if (this.current === controller && !signal.aborted) {
        this.cancel();
        if (source !== 'partial') {
          this.paused = true;
          this.deps.report({ phase: 'error', activity: null, feedback: error instanceof Error ? error.message : String(error) });
        }
      }
      return false;
    } finally {
      if (this.current === controller) {
        this.current = undefined;
        this.source = undefined;
        controller.abort();
      }
    }
  }
  private async speechGate(signal: AbortSignal): Promise<void> {
    this.guard(signal);
    if (this.speech && this.source !== 'partial') {
      await new Promise<void>((resolve) => { this.waitingForSpeech = resolve; });
      this.guard(signal);
      this.waitingForSpeech = undefined;
    }
    this.guard(signal);
  }
  private speechHint(): string {
    return this.liveSpeech ? `用户正在说话（未定稿）：${this.liveSpeech}。` : '';
  }
  private async run(goal: string, signal: AbortSignal, source: NonNullable<FastInput['source']>, initial?: AutomationFrame, note = ''): Promise<boolean> {
    const max = this.deps.maxActions ?? 36;
    const burst = this.deps.burstSteps ?? 12;
    const signatures: string[] = [];
    let waits = 0, turns = 0, actions = 0;
    let frame = initial ?? await this.deps.capture(signal, this.after);
    this.guard(signal);
    let spoken = false;
    let recentMotion: AutomationFrame[] = [];
    const say = (text: string): void => {
      this.guard(signal);
      spoken = true;
      this.add('assistant', text);
      this.deps.report({ assistant: text });
    };
    for (let step = 1; step <= max; step++) {
      await this.speechGate(signal);
      const extra = (this.deps.watch?.drain() ?? []).filter((item) => item.ts > frame.ts).slice(-4);
      const frames = [...recentMotion.filter((item) => item.ts < frame.ts), frame, ...extra].slice(-5);
      recentMotion = [];
      frame = frames.at(-1)!;
      const trigger = step === 1 ? source : 'request';
      if (trigger === 'request') this.deps.report({ phase: 'thinking', activity: '判断下一步', feedback: null });
      let signature = '';
      const result = await this.deps.fast({
        goal, frame, frames, step, note: [this.speechHint(), note].filter(Boolean).join(' '), source: trigger, timeline: [...this.timeline], signal, say,
        ...(this.deps.ink ? { ink: this.deps.ink } : {}),
        execute: async (tool, json) => {
          await this.speechGate(signal);
          if (signature) throw new Error('同一画面不能连续操作');
          signature = `${tool} ${json}`;
          if (trigger === 'partial' && this.previousPrep === signature) throw new Error('已完成本次语音准备');
          if (trigger === 'watch' && !goal) throw new Error('没有用户目标，不能操作设备');
          this.add('tool_call', signature);
          this.deps.report({ phase: 'acting', activity: tool });
          this.deps.history?.append({ kind: 'action', text: signature });
          const pending = this.deps.execute(tool, json, signal);
          this.writer = pending;
          const { content, after } = await pending;
          this.guard(signal);
          this.after = after;
          this.deps.watch?.actionFinished();
          this.deps.history?.append({ kind: 'action_result', text: `${tool} ${content}`.slice(0, 2000), ...(after.dataUrl ? { frames: [after] } : {}) });
          this.add('tool_result', `${tool} ${content}`);
          this.guard(signal);
          if (trigger === 'partial') this.previousPrep = signature;
          return content;
        },
      });
      this.guard(signal);
      turns++;
      note = '';
      if (result.kind === 'action') {
        actions++;
        waits = 0;
        signatures.push(signature || result.tool);
        note = `上一步回执：${result.content.slice(0, 800)}`;
        frame = await this.deps.capture(signal, this.after);
        this.guard(signal);
        this.after = undefined;
      }
      if (trigger === 'partial' || (trigger === 'watch' && (result.kind === 'noop' || result.kind === 'answer' || (spoken && !actions)))) {
        this.deps.report({ phase: 'listening', activity: null });
        return spoken || result.kind === 'action';
      }
      if (result.kind === 'wait') {
        const ms = Math.max(50, Math.min(result.ms ?? 500, 2500));
        await (this.deps.watch?.wait(ms, signal) ?? abortableDelay(ms, signal));
        this.guard(signal);
        waits++;
        const motion = (this.deps.watch?.drain() ?? []).filter((item) => item.ts > frame.ts);
        recentMotion = motion.slice(-5);
        frame = motion.at(-1) ?? await this.deps.capture(signal);
        this.guard(signal);
        const cap = motion.length ? 16 : 8;
        if (waits < cap && step < max) { if (motion.length) turns = Math.min(turns, burst - 2); if (turns < burst) continue; }
        note = `连续等待 ${waits} 轮，请重新判断是否继续。`;
      }
      if (result.kind === 'action') {
        const period = cycle(signatures);
        const failed = /"status"\s*:\s*"(?:error|failed|cancelled)"/.test(result.content);
        if (!period && !failed && turns < burst && step < max) continue;
        if (period) note += ` 检测到 ${period} 步循环，请换一种方案。`;
      } else if (result.kind !== 'wait') {
        note = `${result.kind}: ${result.text}`;
      }
      // Smart reflection policy: a pure non-GUI say/done is a direct answer, not a task to verify.
      if (actions === 0 && (result.kind === 'answer' || result.kind === 'done')) {
        await this.deps.cancelActions();
        this.guard(signal);
        if (result.kind === 'done') {
          const reply = !spoken && result.text ? result.text : '';
          this.deps.report({ phase: 'listening', activity: null, ...(reply ? { assistant: reply } : { feedback: '已完成' }) });
        } else {
          this.deps.report({ phase: 'listening', activity: null });
        }
        return true;
      }
      await this.speechGate(signal);
      this.deps.report({ phase: 'thinking', activity: '慢脑验收中', slow: 'thinking' });
      const motion = this.deps.watch?.drain() ?? [];
      const latest = motion.at(-1);
      if (latest && latest.ts > frame.ts) frame = latest;
      const review = await this.deps.slow({ goal, frame, timeline: [...this.timeline], step, note: [this.speechHint(), note].filter(Boolean).join(' '), trigger: 'verify', signal });
      this.guard(signal);
      this.add('slow', review.nextStep || review.reason);
      this.deps.report({ slow: review });
      if (review.taskCompleted || !review.nextStep || step === max) {
        await this.deps.cancelActions();
        this.guard(signal);
        if (review.taskCompleted && review.decision === 'complete') {
          const reply = review.reason || (!spoken && result.kind === 'answer' ? result.text : '');
          this.deps.report({ phase: 'listening', activity: null, ...(reply ? { assistant: reply } : { feedback: '已完成' }) });
        } else {
          this.paused = true;
          this.deps.report({ phase: 'paused', activity: null, feedback: review.reason || '需要确认下一步' });
        }
        return true;
      }
      note = `后续计划：${review.nextStep}`;
      turns = waits = 0;
      signatures.length = 0;
      recentMotion = (this.deps.watch?.drain() ?? []).filter((item) => item.ts > frame.ts).slice(-4);
      frame = await this.deps.capture(signal);
      this.guard(signal);
    }
    this.pause('本轮操作预算已用完，尚未确认完成');
    return false;
  }
}
