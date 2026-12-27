/** One device writer, independent of microphone/playback. Superseded jobs must drain before handoff. */
import { useChatStore } from '@/stores/chat.store';
import { useDeviceStore } from '@/stores/device.store';
import { finishPointerSession } from '@/lib/window/ai-cursor';
import type { AgentTaskMode } from './agent-task-scheduler';
import { executeLiveDirectTool, isLiveDirectTool } from './live-direct-tools';
import { LiveTapGuard } from './live-tap';
import { isHeldKeyTool, LiveHeldKeys } from './live-held-keys';

type TaskState = 'running' | 'completed' | 'failed' | 'cancelled' | 'paused';
type Task = { taskId: string; message: string; deviceId: string; status: TaskState; result?: string };
type Work = { controller: AbortController; updatingKeys: boolean; done: Promise<void> };
type Report = (activity: string | null, feedback: string | null) => void;
export interface LiveTaskOutcome {
  readonly taskId: string;
  readonly deviceId: string;
  readonly status: 'completed' | 'failed';
  readonly result: string;
}
type ReportOutcome = (outcome: LiveTaskOutcome, afterToolReply?: Promise<boolean>) => void;
const AGENT_ACTIVITY = 'Agent 正在处理任务…';

function argsOf(json: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(json);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('实时工具参数无效');
  return parsed as Record<string, unknown>;
}

export function taskCommand(text: string): string | null {
  const words = text.trim().replace(/[。！？!?，,\s]+$/u, '');
  if (/^(?:先)?(?:停|停下|停止|停止操作|停止任务|取消|取消任务|别点了|算了|stop)$/i.test(words)) return 'stop';
  if (/^(?:暂停|等一下|停一下|先等等|pause)$/i.test(words)) return 'pause';
  if (/^(?:继续|继续任务|继续执行|恢复|resume)$/i.test(words)) return 'resume';
  if (/^(?:进度|任务状态|现在在做什么|现在做到哪[里了]*|做到哪[里了]*|status)$/i.test(words)) return 'status';
  return null;
}

export class LiveTaskRunner {
  private work?: Work;
  private last?: Task;
  private serial = 0;
  private keyGeneration = 0;
  private blocked = false;
  private closed = false;
  private guard = new LiveTapGuard();
  private readonly held = new LiveHeldKeys((message) => this.stop(message));
  readonly owner = `duplex-${crypto.randomUUID()}`;

  get heldLabel(): string | null {
    return this.held.label;
  }

  constructor(private readonly report: Report, private readonly reportOutcome?: ReportOutcome,
    private readonly options: { readonly delegateTasks?: boolean } = {}) {}

  private get directRunning(): boolean {
    return !!this.work && !this.work.controller.signal.aborted;
  }

  acceptInstruction(): void {
    this.blocked = false;
  }

  // Barge-in may stop a short direct gesture, but never cancels the background Agent.
  speechStarted(): void {
    this.acceptInstruction();
    if (this.directRunning && !this.work?.updatingKeys && !this.held.label) {
      this.serial++;
      this.work?.controller.abort();
      finishPointerSession();
      this.report(null, '已打断');
    }
  }

  stop(reason = '任务已停止', paused = false): void {
    this.keyGeneration++;
    this.serial++;
    this.blocked = true;
    this.guard = new LiveTapGuard();
    this.work?.controller.abort();
    const chat = useChatStore.getState();
    chat.stopTaskOwner(this.owner, this.closed);
    void this.held.release().catch(() => undefined);
    if (this.work || !chat.busy) finishPointerSession();
    if (this.last?.status === 'running' || (!paused && this.last?.status === 'paused')) {
      this.last.status = paused ? 'paused' : 'cancelled';
    }
    this.report(null, reason);
  }

  async stopAndDrain(reason = '任务已停止'): Promise<void> {
    this.stop(reason);
    await this.work?.done;
    await this.held.pendingRelease;
  }

  dispose(): void {
    this.closed = true;
    this.stop();
  }

  async control(op: string, afterToolReply?: Promise<boolean>): Promise<string> {
    const chat = useChatStore.getState();
    const active = chat.tasks.active?.owner === this.owner ? chat.tasks.active : null;
    const queued = chat.tasks.queue.filter(({ owner, replacing }) => owner === this.owner && !replacing);
    const queuedCount = queued.length;
    const queuePaused = queued.some((job) => job.paused);
    if (op === 'status') {
      if (this.held.label) {
        this.report(this.held.label, null);
        return Promise.resolve(JSON.stringify({ status: 'holding', heldKeys: this.held.keys, queuedCount }));
      }
      const task = this.last;
      const status = this.directRunning ? 'acting' : active && task?.status === 'running' ?
        (active.stopping ? 'stopping' : 'running') : task?.status ?? 'idle';
      const labels = { acting: '正在操作', running: 'Agent 执行中', stopping: '任务正在停止', completed: '任务已完成',
        failed: '任务失败', cancelled: '任务已停止', paused: '任务已暂停', idle: '没有运行中的任务' };
      const step = status === 'running' ? chat.subtask : null;
      if (this.directRunning || status === 'running' || status === 'stopping') this.report(step || labels[status], null);
      else this.report(null, labels[status]);
      return Promise.resolve(JSON.stringify({ status, taskId: active?.id ?? task?.taskId, step, result: task?.result,
        queuedCount, queuePaused }));
    }
    if (op === 'stop' || op === 'pause') {
      const pause = op === 'pause';
      this.stop(pause ? '任务已暂停' : '任务已停止', pause);
      return Promise.resolve(JSON.stringify({ status: pause ? 'paused' : 'cancelled' }));
    }
    if (op === 'resume' && this.last?.status === 'paused') {
      if (this.last.deviceId !== useDeviceStore.getState().activeId) throw new Error('设备已切换，不能恢复原任务');
      this.acceptInstruction();
      return this.requestTask(this.last.message, 'replace', { resume: true, afterToolReply });
    }
    if (op === 'resume' && queuePaused) {
      this.acceptInstruction();
      const error = chat.resumeTaskQueue(this.owner);
      if (error) throw new Error(error);
      return Promise.resolve(JSON.stringify({ status: 'resumed' }));
    }
    throw new Error(op === 'resume' ? '没有可恢复的任务' : '无效任务指令');
  }

  async run(id: string, name: string, json: string, activity: string, afterToolReply?: Promise<boolean>): Promise<string> {
    if (this.options.delegateTasks === false && name === 'task_control') throw new Error('直控会话不管理后台任务');
    if (name === 'task_control') return this.control(String(argsOf(json).op), afterToolReply);
    if (name === 'get_input_state') {
      return JSON.stringify({ status: 'ok', heldKeys: this.held.keys });
    }
    if (name === 'delegate_task') {
      if (this.options.delegateTasks === false) throw new Error('快慢脑模式不创建后台 Agent 任务');
      const { message, mode: explicitMode, task_id: targetId } = argsOf(json);
      const mode = explicitMode === undefined ? 'queue' : explicitMode;
      if (typeof message !== 'string' || !message.trim()) throw new Error('delegate_task 需要非空 message');
      if (mode !== 'queue' && mode !== 'steer' && mode !== 'replace') throw new Error('无效任务提交方式');
      if (targetId !== undefined && (typeof targetId !== 'string' || !targetId)) throw new Error('无效目标任务编号');
      const current = useChatStore.getState().tasks.active;
      if (mode !== 'queue' && current && !targetId) throw new Error('请指定当前任务编号 task_id');
      return this.requestTask(message, mode, { targetId, dedupe: explicitMode === undefined, afterToolReply });
    }
    if (this.closed || this.blocked) throw new Error('已停止操作，等待用户新指令');
    const deviceId = useDeviceStore.getState().activeId;
    if (!deviceId) throw new Error('请先连接并选择设备');
    if (!isLiveDirectTool(name)) throw new Error('不支持的实时工具：' + name);
    const checkAgent = () => {
      const chat = useChatStore.getState();
      if (chat.busy && !['release_all', 'key_up'].includes(name)) {
        throw new Error(chat.tasks.active?.owner === this.owner ? '已有 Agent 任务，请选择引导、排队或打断并执行' : '其他 AI 会话正在运行');
      }
    };
    checkAgent();

    // A second FC call in the same audio unit may arrive before the first DOWN
    // returns. Serialize key changes so W then A cannot collapse into only A.
    const generation = this.keyGeneration;
    while (this.work?.updatingKeys) {
      await this.work.done;
      if (generation !== this.keyGeneration) return JSON.stringify({ status: 'cancelled' });
    }
    const serial = ++this.serial;
    this.work?.controller.abort();
    this.report(activity, null);
    if (this.work) await this.work.done;
    if (serial !== this.serial) return JSON.stringify({ status: 'cancelled' });
    if (useDeviceStore.getState().activeId !== deviceId) throw new Error('设备已切换，未发送操作');
    checkAgent();
    const controller = new AbortController();
    const work: Work = { controller, updatingKeys: isHeldKeyTool(name), done: Promise.resolve() };
    this.work = work;
    const finish = () => {
      if (this.work === work) this.work = undefined;
    };
    const pending = executeLiveDirectTool({
      toolCallId: id, toolName: name, argumentsJson: json, signal: controller.signal,
      permission: useChatStore.getState().permission, tapGuard: this.guard, held: this.held, externalFeedback: this.options.delegateTasks === false,
    });
    work.done = pending.then(finish, finish);
    try {
      const outcome = await pending;
      if (serial !== this.serial) return JSON.stringify({ status: 'cancelled' });
      this.report(this.held.label, outcome.feedback);
      return outcome.content;
    } catch (error) {
      if (serial !== this.serial) return JSON.stringify({ status: 'cancelled' });
      throw error;
    }
  }

  async requestTask(message: string, mode: AgentTaskMode, options: {
    readonly targetId?: string; readonly resume?: boolean; readonly dedupe?: boolean;
    readonly afterToolReply?: Promise<boolean>;
  } = {}): Promise<string> {
    if (this.options.delegateTasks === false) throw new Error('快慢脑模式不创建后台 Agent 任务');
    if (this.closed || this.blocked) throw new Error('已停止操作，等待用户新指令');
    const deviceId = useDeviceStore.getState().activeId;
    if (!deviceId) throw new Error('请先连接并选择设备');
    const original = message.trim();
    if (!original) throw new Error('任务内容为空');
    const active = useChatStore.getState().tasks.active;
    if (options.targetId && (active?.id !== options.targetId || active.owner !== this.owner)) {
      throw new Error('目标任务已变化，请重新确认');
    }
    if (active && active.owner !== this.owner) throw new Error('其他 AI 会话正在运行');
    if (options.dedupe && active?.owner === this.owner && !active.stopping && active.text === original) {
      return JSON.stringify({ status: 'running', taskId: active.id });
    }
    const pendingRelease = this.held.pendingRelease;
    if (mode !== 'steer' && (this.work || this.held.label || pendingRelease)) {
      if (mode === 'queue' && this.held.label) throw new Error('有持续按键，结束操作后才能派发任务');
      if (mode === 'replace') {
        this.keyGeneration++;
        this.serial++;
        this.work?.controller.abort();
      }
      const serial = this.serial;
      await this.work?.done;
      if (mode === 'replace') await this.held.release();
      else if (pendingRelease) await pendingRelease;
      if (this.closed || this.blocked || serial !== this.serial) return JSON.stringify({ status: 'cancelled' });
      if (deviceId !== useDeviceStore.getState().activeId) throw new Error('设备已切换，未发送操作');
      if (this.held.label) throw new Error('有持续按键，结束操作后才能派发任务');
    }

    let started: Task | undefined;
    const receipt = useChatStore.getState().submitTask({
      text: options.resume ? '从当前画面核对进度后继续，不重复已完成步骤：' + original : original,
      owner: this.owner, delegated: true, targetId: options.targetId,
      onStart: (taskId) => {
        started = { taskId, deviceId, message: original, status: 'running' };
        this.last = started;
        this.report(options.resume ? '正在恢复任务…' : AGENT_ACTIVITY, null);
      },
      onSteer: (text) => { if (started) started.message += `\n补充要求：${text}`; },
    }, mode);
    if (receipt.status === 'rejected') throw new Error(receipt.message);
    if (receipt.status !== 'steering') {
      void receipt.completion.then(({ status, text }) => {
        if (!started || this.closed || started.status !== 'running') return;
        started.status = status;
        started.result = text;
        if (this.last === started) this.report(null, status === 'completed' ? 'Agent 任务已完成' : text);
        // A queued successor may already be active; that must not hide this task's outcome.
        if (status !== 'cancelled') this.reportOutcome?.({ taskId: started.taskId, deviceId, status, result: text }, options.afterToolReply);
      });
    }
    // Exactly one immediate tool reply; completion is a separate live-session notice.
    return JSON.stringify({ status: receipt.status, taskId: receipt.taskId });
  }
}
