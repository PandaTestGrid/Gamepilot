/** Protocol-independent goal/action loop for the HTTP fast-brain adapter. No device or Agent APIs. */
import type { HttpFastResult } from './http-fast-brain';
import type { DualBrainDecision, DualBrainTimelineEntry } from './dual-brain-prompt';

export interface AutomationFrame { readonly dataUrl: string; readonly index: number; readonly ts: number }
export type AutomationPhase = 'listening' | 'thinking' | 'acting' | 'paused' | 'error';
export interface AutomationUpdate {
  readonly phase?: AutomationPhase;
  readonly activity?: string | null;
  readonly feedback?: string | null;
  readonly assistant?: string;
  readonly slow?: 'thinking' | DualBrainDecision;
}
export interface HttpAutomationDependencies {
  readonly capture: (signal: AbortSignal, after?: AutomationFrame) => Promise<AutomationFrame>;
  readonly fast: (input: {
    goal: string; frame: AutomationFrame; timeline: readonly DualBrainTimelineEntry[]; signal: AbortSignal;
    execute: (tool: string, json: string) => Promise<string>;
  }) => Promise<HttpFastResult>;
  readonly slow: (input: {
    goal: string; frame: AutomationFrame; timeline: readonly DualBrainTimelineEntry[];
    trigger: 'plan' | 'verify'; signal: AbortSignal;
  }) => Promise<DualBrainDecision>;
  readonly execute: (tool: string, json: string, signal: AbortSignal) => Promise<{ content: string; after: AutomationFrame }>;
  readonly cancelActions: () => Promise<void>;
  readonly report: (update: AutomationUpdate) => void;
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

export class HttpAutomation {
  private epoch = 0;
  private progress = 0;
  private controller: AbortController | null = null;
  private work: Promise<void> = Promise.resolve();
  private writer: Promise<unknown> = Promise.resolve();
  private drain: Promise<void> = Promise.resolve();
  private slowController: AbortController | null = null;
  private goal = '';
  private timeline: DualBrainTimelineEntry[] = [];
  private lastFrame?: AutomationFrame;
  private closed = false;
  constructor(private readonly deps: HttpAutomationDependencies) {}

  private add(kind: DualBrainTimelineEntry['kind'], text: string): void {
    this.timeline.push({ at: Date.now(), kind, text: text.slice(0, 2000) });
    this.timeline = this.timeline.slice(-80);
  }
  private valid(run: number, signal: AbortSignal): boolean {
    return !this.closed && run === this.epoch && !signal.aborted;
  }
  private requireCurrent(run: number, signal: AbortSignal): void {
    if (!this.valid(run, signal)) throw new DOMException('已取消', 'AbortError');
  }

  submit(text: string): Promise<void> {
    if (this.closed) return Promise.reject(new Error('自动化会话已关闭'));
    const message = text.trim();
    if (!message) return Promise.resolve();
    this.cancel();
    const run = this.epoch;
    const controller = new AbortController();
    this.controller = controller;
    this.goal = message;
    this.add('user', message);
    const watchdog = setTimeout(() => {
      if (this.valid(run, controller.signal)) this.pause('本轮操作超时，尚未确认完成');
    }, 120_000);
    this.work = this.run(run, controller.signal).catch((error: unknown) => {
      if (this.valid(run, controller.signal)) {
        this.cancel();
        this.deps.report({ phase: 'error', activity: null, feedback: error instanceof Error ? error.message : String(error) });
      }
    }).finally(() => clearTimeout(watchdog));
    return this.work;
  }
  pause(reason = '已暂停'): void {
    this.cancel();
    this.deps.report({ phase: 'paused', activity: null, feedback: reason });
  }
  resume(): Promise<void> {
    return this.goal ? this.submit(this.goal) : Promise.reject(new Error('没有可继续的目标'));
  }
  cancel(): void {
    this.epoch++;
    this.controller?.abort();
    this.slowController?.abort();
    this.drain = this.deps.cancelActions();
    void this.drain.catch(() => undefined);
  }
  async close(): Promise<void> {
    this.closed = true;
    this.cancel();
    await this.writer.catch(() => undefined);
    await this.drain;
  }

  private async reflect(run: number, signal: AbortSignal, trigger: 'plan' | 'verify'): Promise<DualBrainDecision | null> {
    this.slowController?.abort();
    const controller = new AbortController();
    this.slowController = controller;
    const abort = (): void => controller.abort();
    signal.addEventListener('abort', abort, { once: true });
    const version = this.progress;
    try {
      this.requireCurrent(run, signal);
      const frame = await this.deps.capture(controller.signal, this.lastFrame);
      this.requireCurrent(run, signal);
      this.deps.report({ slow: 'thinking' });
      const result = await this.deps.slow({ goal: this.goal, frame, timeline: [...this.timeline], trigger, signal: controller.signal });
      if (!this.valid(run, signal) || controller.signal.aborted || version !== this.progress) return null;
      this.add('slow', result.nextStep || result.reason || result.decision);
      this.deps.report({ slow: result });
      return result;
    } catch (error) {
      if (!this.valid(run, signal) || controller.signal.aborted) return null;
      if (trigger === 'verify') throw error;
      return null; // A speculative plan failure must not stop fast execution.
    } finally {
      signal.removeEventListener('abort', abort);
      if (this.slowController === controller) this.slowController = null;
    }
  }

  private async run(run: number, signal: AbortSignal): Promise<void> {
    await this.writer.catch(() => undefined); // A replacement may not overlap the old device gesture.
    await this.drain;
    this.requireCurrent(run, signal);
    this.progress = 0;
    let frame = await this.deps.capture(signal, this.lastFrame);
    this.requireCurrent(run, signal);
    void this.reflect(run, signal, 'plan').catch(() => undefined);
    const max = this.deps.maxActions ?? 48;
    const burst = this.deps.burstSteps ?? 12;
    const deadline = Date.now() + 120_000;
    let actions = 0;
    let waits = 0;
    while (this.valid(run, signal)) {
      if (Date.now() >= deadline || actions >= max) {
        await this.deps.cancelActions();
        this.requireCurrent(run, signal);
        this.deps.report({ phase: 'paused', activity: null, feedback: '本轮操作预算已用完，尚未确认完成' });
        return;
      }
      this.deps.report({ phase: 'thinking', activity: '快脑判断中', feedback: null });
      const result = await this.deps.fast({
        goal: this.goal, frame, timeline: [...this.timeline], signal,
        execute: async (tool, json) => {
          this.requireCurrent(run, signal);
          if (Date.now() >= deadline || actions >= max) throw new Error('操作预算已用完');
          this.add('tool_call', `${tool} ${json}`);
          this.deps.report({ phase: 'acting', activity: tool });
          const pending = this.deps.execute(tool, json, signal);
          this.writer = pending;
          return pending.then(({ content, after }) => {
            this.requireCurrent(run, signal);
            this.progress++;
            this.lastFrame = after;
            this.add('tool_result', `${tool} ${content}`);
            return content;
          });
        },
      });
      this.requireCurrent(run, signal);
      if (result.kind === 'answer' && actions === 0) {
        await this.deps.cancelActions();
        this.requireCurrent(run, signal);
        this.slowController?.abort();
        this.add('assistant', result.text);
        this.deps.report({ phase: 'listening', activity: null, assistant: result.text });
        return;
      }
      if (result.kind === 'action') {
        actions++;
        waits = 0;
        // An ACK is not evidence. Capture waits for an actual newer source frame.
        frame = await this.deps.capture(signal, this.lastFrame);
        this.requireCurrent(run, signal);
      } else if (result.kind === 'wait') {
        waits++;
        await abortableDelay(400, signal);
        frame = await this.deps.capture(signal);
        this.requireCurrent(run, signal);
      }
      const exhausted = actions >= max || Date.now() >= deadline;
      const failed = result.kind === 'action' && /"status"\s*:\s*"(?:error|cancelled)"/.test(result.content);
      if (result.kind === 'done' || result.kind === 'answer' || waits >= 3 || failed || exhausted || (actions > 0 && actions % burst === 0)) {
        this.deps.report({ phase: 'thinking', activity: '慢脑验收中' });
        const verification = await this.reflect(run, signal, 'verify');
        this.requireCurrent(run, signal);
        if (verification?.decision === 'complete' && verification.taskCompleted) {
          await this.deps.cancelActions();
          this.requireCurrent(run, signal);
          this.deps.report({ phase: 'listening', activity: null, assistant: verification.reason || '已完成' });
          return;
        }
        if (exhausted || !verification?.nextStep || verification.taskCompleted) {
          await this.deps.cancelActions();
          this.requireCurrent(run, signal);
          this.deps.report({ phase: 'paused', activity: null,
            feedback: exhausted ? '本轮操作预算已用完，尚未确认完成' : verification?.reason || '需要补充指令或确认当前画面' });
          return;
        }
        waits = 0;
      }
    }
  }
}
