/** GamePilot realtime adapter. Voice stays on the provider socket; captions are not executable commands. */
import { liveVideoContinue, liveVideoFrame, liveVideoInstruction, liveVideoInterrupt, liveVideoToolResult } from '@/lib/rpc';
import { compositeMarkupJpeg } from '@/lib/device/screen-markup';
import { useScreenMarkupStore } from '@/stores/screenMarkup.store';
import { sessionHandleOrNull } from '@/stores/session/access';
import { RealtimeLoop, type RealtimeUpdate } from './realtime-loop';
import { taskCommand, type LiveTaskRunner } from './live-task-runner';
import { recordForegroundTarget, runForegroundInkInstruction, runForegroundInkTool } from './foreground-ink';

interface SessionOptions {
  sessionId: string;
  deviceId: string;
  writer: LiveTaskRunner;
  providerVoiceOnly: () => boolean;
  current: () => boolean;
  report: (update: RealtimeUpdate) => void;
}

export class RealtimeSession {
  private readonly loop: RealtimeLoop;
  private revision = 0;
  private pending = new Set<Promise<void>>();
  private lastGoal = '';
  private blocked = false;
  private sending = false;
  private speechId = '';
  private closed = false;
  private ending?: Promise<void>;
  private anonymousVoice = false;
  constructor(private readonly options: SessionOptions) {
    const { sessionId, deviceId, writer } = options;
    this.loop = new RealtimeLoop({
      execute: async (id, tool, args, signal) => {
        this.check(signal);
        if (tool === 'draw_on_screen') return runForegroundInkTool(deviceId, args);
        writer.acceptInstruction();
        return writer.run(id, tool, args, '正在操作设备');
      },
      ink: (instruction) => Promise.resolve(runForegroundInkInstruction(deviceId, instruction)),
      cancelActions: () => writer.stopAndDrain(''),
      frameBaseline: () => ({ index: sessionHandleOrNull()?.getState().frames[deviceId]?.index ?? -1, ts: Date.now() / 1000 }),
      captureFresh: async (after, signal) => {
        this.check(signal);
        const frame = await this.snapshot(after.index, after.ts);
        this.check(signal);
        return frame;
      },
      continueTurn: async (frame, prompt, signal) => {
        this.check(signal);
        await liveVideoContinue(sessionId, frame.image, prompt);
      },
      report: (update) => { if (this.valid()) options.report(update); },
    });
  }
  private valid(): boolean { return !this.closed && this.options.current(); }
  private check(signal: AbortSignal): void {
    if (!this.valid() || this.blocked || signal.aborted) throw new DOMException('实时目标已停止', 'AbortError');
  }
  private async snapshot(index?: number, ts?: number) {
    const { deviceId } = this.options;
    const frame = await liveVideoFrame(deviceId, index, ts);
    if (frame.target) recordForegroundTarget(deviceId, frame.target);
    const strokes = useScreenMarkupStore.getState().strokes[deviceId] ?? [];
    const jpeg = strokes.length ? await compositeMarkupJpeg(frame.image, strokes) : frame.image;
    if (!/^data:image\/jpeg;base64,.+/.test(jpeg)) throw new Error('未取得有效的设备画面');
    return { ...frame, image: jpeg.slice(jpeg.indexOf(',') + 1) };
  }
  private invalidate(): number {
    this.pending = new Set();
    this.ending = undefined;
    this.anonymousVoice = false;
    this.blocked = true;
    this.sending = false;
    return ++this.revision;
  }
  async submit(text: string): Promise<void> {
    const op = taskCommand(text);
    if (op === 'status') {
      this.options.report({ phase: this.loop.active ? 'working' : 'listening', status: this.loop.active ? 'running' : 'completed',
        goal: this.loop.goalText, steps: this.loop.steps, text: this.loop.active ? `已执行 ${this.loop.steps} 轮` : '等待指令' });
      return;
    }
    if (op === 'stop' || op === 'pause') {
      await Promise.all([this.stop('已暂停'), liveVideoInterrupt(this.options.sessionId)]);
      return;
    }
    const goal = op === 'resume' ? this.lastGoal : text.trim();
    if (!goal) throw new Error('没有可继续的目标');
    const revision = this.invalidate();
    const current = () => this.valid() && this.revision === revision;
    const wasRunning = this.loop.active;
    this.sending = true;
    try {
      await this.loop.startGoal(goal);
      if (!current()) return;
      if (wasRunning) await liveVideoInterrupt(this.options.sessionId);
      if (!current()) return;
      const frame = await this.snapshot();
      if (!current()) return;
      await liveVideoInstruction(this.options.sessionId, goal, frame.image);
      if (!current()) return;
      this.lastGoal = goal;
      this.blocked = false;
    } catch (error) {
      if (current()) { await this.loop.cancel('文字指令未送达'); throw error; }
    } finally { if (current()) this.sending = false; }
  }
  /** A provider can act before local ASR has produced a final. Do not submit the same audio as text again. */
  speech(id: string, text: string, final: boolean): void {
    if (!text.trim() || !this.valid()) return;
    if (final) this.lastGoal = text;
    if (this.speechId === id) return;
    this.speechId = id;
    if (this.anonymousVoice) { this.anonymousVoice = false; return; }
    this.invalidate();
    this.blocked = false;
    void this.loop.startGoal(text).catch(() => this.stop('无法开始新目标')).catch(() => undefined);
  }
  tool(id: string, name: string, json: string): Promise<void> {
    const revision = this.revision;
    if (!this.blocked && !this.loop.active && (!this.loop.goalText || this.options.providerVoiceOnly())) {
      this.anonymousVoice = true;
      void this.loop.startGoal('实时语音').catch(() => undefined);
    }
    const reply = (async () => {
      const content = this.blocked || this.sending ? '{"status":"cancelled"}' : await this.loop.enqueueTool(id, name, json);
      if (!this.valid()) return;
      await liveVideoToolResult(this.options.sessionId, id, revision === this.revision ? content : '{"status":"cancelled"}');
    })();
    this.pending.add(reply);
    return reply;
  }
  turnComplete(): Promise<void> {
    if (this.ending) return this.ending;
    const ending = this.finishTurn().finally(() => { if (this.ending === ending) this.ending = undefined; });
    this.ending = ending;
    return ending;
  }
  private async finishTurn(): Promise<void> {
    const revision = this.revision;
    const replies = this.pending;
    this.pending = new Set();
    if (this.blocked || !this.valid()) return;
    try { await Promise.all(replies); } catch (error) {
      if (this.valid() && revision === this.revision) { await this.stop('动作回执未送达'); throw error; }
      return;
    }
    if (this.valid() && !this.blocked && revision === this.revision) await this.loop.turnComplete();
  }
  async stop(reason: string): Promise<void> {
    this.invalidate();
    await this.loop.cancel(reason);
  }
  async close(): Promise<void> {
    this.closed = true;
    this.invalidate();
    await this.loop.close();
  }
}
