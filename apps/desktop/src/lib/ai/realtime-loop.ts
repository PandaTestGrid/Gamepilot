/** Independent realtime action worker and model-turn continuation. No HTTP planner. */
import type { AiInkInstruction } from '@/lib/voice/ai-ink';
import { parseScreenActionLine, type ScreenAction } from './action-language';

export interface RealtimeFrame {
  readonly image: string;
  readonly index: number;
  readonly ts: number;
}
export interface RealtimeBaseline { readonly index: number; readonly ts: number }
export interface RealtimeUpdate {
  readonly phase: 'working' | 'listening' | 'paused' | 'error';
  readonly status: 'running' | 'completed' | 'max_steps' | 'failed' | 'cancelled';
  readonly goal: string | null;
  readonly steps: number;
  readonly activity?: 'Action' | 'Planning' | null;
  readonly text?: string;
  /** Speech/display payload emitted exactly once for a say command; text is task/status feedback. */
  readonly say?: string;
}
export interface RealtimeDependencies {
  readonly execute: (id: string, name: string, argsJson: string, signal: AbortSignal) => Promise<string>;
  readonly captureFresh: (after: RealtimeBaseline, signal: AbortSignal) => Promise<RealtimeFrame>;
  readonly continueTurn: (frame: RealtimeFrame, prompt: string, signal: AbortSignal) => Promise<void>;
  readonly cancelActions: () => Promise<void>;
  readonly ink?: (instruction: AiInkInstruction) => Promise<string>;
  readonly report: (update: RealtimeUpdate) => void;
  /** Source sequence at action completion; ts must be Unix seconds, not milliseconds. */
  readonly frameBaseline?: () => RealtimeBaseline;
  readonly maxSteps?: number;
}
interface ModelTurn {
  readonly id: number;
  anyCommand: boolean;
  actedGui: boolean;
  sawTerminal: boolean;
  closing: boolean;
  failed: boolean;
  text: string;
  after: RealtimeBaseline | null;
}
interface Goal {
  readonly epoch: number;
  readonly text: string;
  readonly controller: AbortController;
  steps: number;
  active: boolean;
  turn: ModelTurn;
}

const GUI_TOOLS = new Set([
  'tap_screen', 'swipe_screen', 'type_text', 'press_key', 'keyboard_control',
  'key_down', 'key_up', 'set_held_keys', 'release_all', 'android_key', 'android_launch_app',
  'ios_key', 'swipe_direction', 'windows_shortcut', 'macos_shortcut', 'mouse_scroll',
  'move_pointer', 'scroll_screen', 'open_app', 'open_url',
]);
const NON_GUI_TOOLS = new Set(['get_input_state']);
const OVERLAY_TOOLS = new Set(['draw_on_screen']);
const MAX_LINE_LENGTH = 16_384;
const cancelled = (): string => JSON.stringify({ status: 'cancelled', message: '实时目标已更新或停止' });
const failed = (message: string): string => JSON.stringify({ status: 'error', message });
const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error);
const newTurn = (id: number): ModelTurn => ({
  id, anyCommand: false, actedGui: false, sawTerminal: false, closing: false,
  failed: false, text: '', after: null,
});

function argsObject(json: string): Record<string, unknown> {
  if (json.length > MAX_LINE_LENGTH) throw new Error('实时工具参数过长');
  const value: unknown = JSON.parse(json);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('实时工具参数必须是 JSON 对象');
  return value as Record<string, unknown>;
}
function unsuccessful(content: string): boolean {
  try {
    const value: unknown = JSON.parse(content);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const result = value as Record<string, unknown>;
    return result.status === 'error' || result.status === 'failed' || result.status === 'cancelled' || result.ok === false;
  } catch { return false; }
}
function wait(ms: number, signal: AbortSignal): Promise<void> {
  if (!Number.isFinite(ms) || ms < 0 || ms > 60_000) return Promise.reject(new Error('实时等待时长无效'));
  if (signal.aborted) return Promise.reject(new DOMException('已取消', 'AbortError'));
  return new Promise((resolve, reject) => {
    const abort = (): void => { clearTimeout(timer); reject(new DOMException('已取消', 'AbortError')); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, ms);
    signal.addEventListener('abort', abort, { once: true });
  });
}

export class RealtimeLoop {
  private epoch = 0;
  private goal: Goal | null = null;
  private queue: Promise<void> = Promise.resolve();
  private actionWork: Promise<unknown> = Promise.resolve();
  private releaseWork: Promise<void> = Promise.resolve();
  private lineBuffer = '';
  private sequence = 0;
  private closed = false;
  private calls = new Map<string, Promise<string>>();
  private readonly maxSteps: number;

  constructor(private readonly deps: RealtimeDependencies) {
    this.maxSteps = Number.isFinite(deps.maxSteps) ? Math.max(1, Math.floor(deps.maxSteps ?? 36)) : 36;
  }
  get active(): boolean { return this.goal?.active === true; }
  get steps(): number { return this.goal?.steps ?? 0; }
  get goalText(): string | null { return this.goal?.text ?? null; }

  private current(goal: Goal): boolean {
    return !this.closed && this.goal === goal && this.epoch === goal.epoch && goal.active && !goal.controller.signal.aborted;
  }
  private report(goal: Goal, phase: RealtimeUpdate['phase'], status: RealtimeUpdate['status'], text?: string,
    activity: RealtimeUpdate['activity'] = null): void {
    if (this.closed || this.goal !== goal || this.epoch !== goal.epoch) return;
    this.deps.report({ phase, status, goal: goal.text, steps: goal.steps, activity, ...(text === undefined ? {} : { text }) });
  }
  private release(): Promise<void> {
    let release: Promise<void>;
    try { release = this.deps.cancelActions(); } catch (error) {
      release = Promise.reject(error instanceof Error ? error : new Error(messageOf(error), { cause: error }));
    }
    this.releaseWork = Promise.all([this.releaseWork, release, this.actionWork.catch(() => undefined)]).then(() => undefined);
    void this.releaseWork.catch(() => undefined);
    return this.releaseWork;
  }
  private invalidate(): number {
    this.epoch++;
    this.goal?.controller.abort();
    if (this.goal) this.goal.active = false;
    this.lineBuffer = '';
    this.calls = new Map();
    this.queue = this.release();
    return this.epoch;
  }

  /** Parent sends the initial user goal through its provider transport after this handoff resolves. */
  async startGoal(text: string): Promise<void> {
    if (this.closed) throw new Error('实时动作会话已关闭');
    const value = text.trim();
    if (!value) throw new Error('实时目标不能为空');
    const epoch = this.invalidate();
    const goal: Goal = { epoch, text: value, controller: new AbortController(), active: true, steps: 0, turn: newTurn(0) };
    this.goal = goal;
    try {
      await this.queue;
      if (this.current(goal)) this.report(goal, 'working', 'running', undefined, 'Action');
    } catch (error) {
      if (this.current(goal)) {
        goal.active = false;
        goal.controller.abort();
        this.report(goal, 'error', 'failed', messageOf(error));
      }
      throw error;
    }
  }

  private enqueue(goal: Goal, turn: ModelTurn, operation: () => Promise<string>): Promise<string> {
    const pending = this.queue.then(async () => {
      if (!this.current(goal) || goal.turn !== turn || turn.failed || turn.sawTerminal) return cancelled();
      try { return await operation(); } catch (error) {
        if (!this.current(goal)) return cancelled();
        turn.failed = true;
        turn.text = messageOf(error);
        this.report(goal, 'error', 'failed', turn.text);
        return failed(turn.text);
      }
    });
    this.queue = pending.then(() => undefined, () => undefined);
    return pending;
  }

  /** Provider FC and parsed command-line tools share the same single serial writer. */
  enqueueTool(id: string, name: string, json: string): Promise<string> {
    const goal = this.goal;
    if (!goal || !this.current(goal) || goal.turn.closing) return Promise.resolve(cancelled());
    const key = `${goal.epoch}:${id}`;
    const previous = this.calls.get(key);
    if (previous) return previous;
    const turn = goal.turn;
    const pending = this.enqueue(goal, turn, async () => {
      const args = argsObject(json);
      turn.anyCommand = true;
      if (name === 'say' || name === 'done' || name === 'noop' || name === 'escalate') {
        const text = typeof args.text === 'string' ? args.text : typeof args.message === 'string' ? args.message : '';
        return this.bookkeep(goal, turn, { kind: name, text, raw: `${name} ${JSON.stringify(text)}` });
      }
      if (!GUI_TOOLS.has(name) && !NON_GUI_TOOLS.has(name) && !OVERLAY_TOOLS.has(name)) throw new Error(`实时模式不支持工具：${name}`);
      this.report(goal, 'working', 'running', undefined, 'Action');
      const work = this.deps.execute(id, name, json, goal.controller.signal);
      this.actionWork = work;
      const content = await work;
      if (!this.current(goal)) return cancelled();
      if (unsuccessful(content)) {
        turn.failed = true;
        turn.text = content;
        this.report(goal, 'error', 'failed', content);
        return content;
      }
      if (GUI_TOOLS.has(name) || OVERLAY_TOOLS.has(name)) {
        turn.actedGui = true;
        const source = this.deps.frameBaseline?.();
        turn.after = { index: source?.index ?? -1, ts: Math.max(source?.ts ?? 0, Date.now() / 1000) };
      }
      return content;
    });
    this.calls.set(key, pending);
    if (this.calls.size > 512) this.calls.delete(this.calls.keys().next().value ?? '');
    return pending;
  }

  private async bookkeep(goal: Goal, turn: ModelTurn, action: Exclude<ScreenAction, { kind: 'tool' } | { kind: 'ink' }>): Promise<string> {
    turn.anyCommand = true;
    if (action.kind === 'wait') {
      this.actionWork = wait(action.ms, goal.controller.signal);
      await this.actionWork;
      if (!this.current(goal)) return cancelled();
      turn.actedGui = true; // A timed observation needs a fresh screen.
      const source = this.deps.frameBaseline?.();
      turn.after = { index: source?.index ?? -1, ts: Math.max(source?.ts ?? 0, Date.now() / 1000) };
      return JSON.stringify({ status: 'ok', waitedMs: action.ms });
    }
    turn.text = action.text;
    if (action.kind === 'escalate') {
      turn.failed = true;
      this.report(goal, 'paused', 'failed', action.text || '实时模式需要用户接管，不调用 HTTP 慢脑');
      return failed(action.text || '实时模式不调用 HTTP 慢脑');
    }
    if (action.kind === 'done' || action.kind === 'noop') turn.sawTerminal = true;
    else if (this.current(goal)) this.deps.report({
      phase: 'working', status: 'running', goal: goal.text, steps: goal.steps, activity: 'Action', say: action.text,
    });
    return JSON.stringify({ status: 'ok', type: action.kind, text: action.text });
  }

  onCommand(action: ScreenAction): Promise<string> {
    if (action.kind === 'tool') return this.enqueueTool(`command-${++this.sequence}`, action.tool, action.argsJson);
    const goal = this.goal;
    if (!goal || !this.current(goal) || goal.turn.closing) return Promise.resolve(cancelled());
    const turn = goal.turn;
    if (action.kind === 'ink') {
      return this.enqueue(goal, turn, async () => {
        turn.anyCommand = true;
        this.report(goal, 'working', 'running', undefined, 'Action');
        const content = await (this.deps.ink?.(action.instruction) ?? Promise.resolve(failed('当前模式不支持屏幕标注')));
        if (!this.current(goal)) return cancelled();
        if (unsuccessful(content)) {
          turn.failed = true;
          turn.text = content;
          this.report(goal, 'error', 'failed', content);
          return content;
        }
        turn.actedGui = true;
        const source = this.deps.frameBaseline?.();
        turn.after = { index: source?.index ?? -1, ts: Math.max(source?.ts ?? 0, Date.now() / 1000) };
        return content;
      });
    }
    return this.enqueue(goal, turn, () => this.bookkeep(goal, turn, action));
  }

  private consumeLine(line: string): void {
    const goal = this.goal;
    if (!goal || !this.current(goal)) return;
    try {
      if (line.length > MAX_LINE_LENGTH) throw new Error('实时动作行过长');
      const action = parseScreenActionLine(line);
      if (action) void this.onCommand(action).catch(() => undefined);
    } catch (error) {
      const turn = goal.turn;
      void this.enqueue(goal, turn, () => Promise.reject(
        error instanceof Error ? error : new Error(messageOf(error), { cause: error }),
      )).catch(() => undefined);
    }
  }
  onTextDelta(chunk: string): void {
    if (!this.goal || !this.current(this.goal) || this.goal.turn.closing || !chunk) return;
    this.lineBuffer += chunk;
    while (this.lineBuffer.includes('\n')) {
      const newline = this.lineBuffer.indexOf('\n');
      const line = this.lineBuffer.slice(0, newline);
      this.lineBuffer = this.lineBuffer.slice(newline + 1);
      this.consumeLine(line);
    }
    if (this.lineBuffer.length > MAX_LINE_LENGTH) {
      const line = this.lineBuffer;
      this.lineBuffer = '';
      this.consumeLine(line);
    }
  }

  private async finish(goal: Goal, status: 'completed' | 'max_steps' | 'failed', text?: string): Promise<void> {
    if (!this.current(goal)) return;
    goal.active = false;
    goal.controller.abort();
    try { await this.release(); } catch (error) {
      if (this.goal === goal && this.epoch === goal.epoch) this.report(goal, 'error', 'failed', messageOf(error));
      return;
    }
    this.report(goal, status === 'failed' ? 'error' : 'listening', status, text);
  }

  /** End-of-turn sentinel drains preceding actions; steps count model turns, not individual device writes. */
  turnComplete(): Promise<void> {
    const goal = this.goal;
    if (!goal || !this.current(goal) || goal.turn.closing) return Promise.resolve();
    const remainder = this.lineBuffer.trim();
    this.lineBuffer = '';
    if (remainder) this.consumeLine(remainder);
    const turn = goal.turn;
    turn.closing = true;
    const pending = this.queue.then(async () => {
      if (!this.current(goal) || goal.turn !== turn) return;
      goal.steps++;
      if (turn.failed) { await this.finish(goal, 'failed', turn.text); return; }
      if (!turn.actedGui || turn.sawTerminal) { await this.finish(goal, 'completed', turn.text); return; }
      if (goal.steps >= this.maxSteps) { await this.finish(goal, 'max_steps', 'max_steps'); return; }
      this.report(goal, 'working', 'running', undefined, 'Planning');
      const after = turn.after ?? { index: -1, ts: Date.now() / 1000 };
      try {
        const frame = await this.deps.captureFresh(after, goal.controller.signal);
        if (!this.current(goal) || goal.turn !== turn) return;
        if (frame.index <= after.index || frame.ts <= after.ts) throw new Error('实时动作后没有新画面');
        goal.turn = newTurn(turn.id + 1);
        this.report(goal, 'working', 'running', undefined, 'Action');
        const prompt = `请以这张新画面核对当前目标。轮次 ${goal.steps}/${this.maxSteps}；继续时输出所需动作，停止时输出 done 或 noop。不要重复上一轮已生效的操作。`;
        await this.deps.continueTurn(frame, prompt, goal.controller.signal);
      } catch (error) {
        if (this.current(goal)) await this.finish(goal, 'failed', messageOf(error));
      }
    });
    this.queue = pending.catch(() => undefined);
    return pending;
  }

  async cancel(reason = 'user_stop'): Promise<void> {
    const old = this.goal;
    const epoch = this.invalidate();
    this.goal = null;
    await this.releaseWork;
    if (!this.closed && this.epoch === epoch && !this.goal) {
      this.deps.report({ phase: 'paused', status: 'cancelled', goal: old?.text ?? null, steps: old?.steps ?? 0, activity: null, text: reason });
    }
  }
  async close(): Promise<void> {
    this.closed = true;
    await this.cancel('closed');
  }
}
