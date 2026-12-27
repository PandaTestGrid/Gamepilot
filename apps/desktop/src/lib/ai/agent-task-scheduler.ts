/** Admission for chat and duplex Agent runs. A cancelled run still owns the slot until cleanup returns. */
export type AgentTaskMode = 'steer' | 'queue' | 'replace';

export interface AgentTaskOutcome {
  readonly status: 'completed' | 'failed' | 'cancelled';
  readonly text: string;
}

export interface AgentTaskInput {
  readonly text: string;
  readonly images?: readonly string[];
  readonly pluginMode?: boolean;
  readonly owner?: string;
  readonly targetId?: string;
  readonly delegated?: boolean;
  readonly steerable?: boolean;
  readonly onStart?: (id: string) => void;
  readonly onSteer?: (text: string) => void;
}

export type AgentTaskReceipt =
  | { readonly status: 'rejected'; readonly message: string }
  | { readonly status: 'steering'; readonly taskId: string }
  | {
      readonly status: 'running' | 'queued' | 'replacing';
      readonly taskId: string;
      readonly completion: Promise<AgentTaskOutcome>;
    };

interface TaskItem {
  readonly id: string;
  readonly text: string;
  readonly owner?: string;
}

export interface AgentTaskSnapshot {
  readonly active: (TaskItem & { readonly steerable: boolean; readonly stopping: boolean; readonly steering: boolean }) | null;
  readonly queue: readonly (TaskItem & { readonly replacing: boolean; readonly paused: boolean })[];
  /** Aggregate flag; individual views use the pause state of their own items. */
  readonly paused: boolean;
}

export interface AgentTaskRun extends TaskItem {
  readonly images?: readonly string[];
  readonly pluginMode?: boolean;
  readonly delegated: boolean;
  readonly signal: AbortSignal;
  /** Aborts preflight (permission prompts), not a tool which has already started. */
  readonly preflightSignal: () => AbortSignal;
  readonly hasSteering: () => boolean;
  readonly takeSteering: () => readonly string[];
}

interface Job extends TaskItem {
  readonly input: AgentTaskInput;
  readonly scope: string;
  readonly completion: Promise<AgentTaskOutcome>;
  readonly resolve: (outcome: AgentTaskOutcome) => void;
}

interface Active {
  readonly job: Job;
  readonly controller: AbortController;
  steering: string[];
  preflight: AbortController;
}

interface SchedulerPort {
  readonly scope: () => string;
  readonly execute: (task: AgentTaskRun) => Promise<AgentTaskOutcome>;
  readonly interrupt: () => void;
  readonly changed: (snapshot: AgentTaskSnapshot) => void;
  readonly errorText: (error: unknown) => string;
}

const cancelled: AgentTaskOutcome = { status: 'cancelled', text: '任务已取消' };
const rejected = (message: string): AgentTaskReceipt => ({ status: 'rejected', message });
const MAX_QUEUED = 32;
const item = ({ id, text, owner }: TaskItem): TaskItem => ({ id, text, owner });

export class AgentTaskScheduler {
  private sequence = 0;
  private active: Active | null = null;
  private next: Job | null = null;
  private queue: Job[] = [];
  private readonly paused = new Set<string | undefined>();

  constructor(private readonly port: SchedulerPort) {}

  snapshot(): AgentTaskSnapshot {
    const active = this.active;
    return {
      active: active && {
        ...item(active.job),
        steerable: active.job.input.steerable !== false && active.job.scope === this.port.scope(),
        stopping: active.controller.signal.aborted,
        steering: active.steering.length > 0,
      },
      queue: [
        ...(this.next ? [{ ...item(this.next), replacing: true, paused: false }] : []),
        ...this.queue.map((job) => ({ ...item(job), replacing: false, paused: this.paused.has(job.owner) })),
      ],
      paused: this.queue.some((job) => this.paused.has(job.owner)),
    };
  }

  submit(input: AgentTaskInput, mode: AgentTaskMode = 'queue'): AgentTaskReceipt {
    const text = input.text.trim();
    const hasImages = Boolean(input.images?.length);
    if (!text && !hasImages) return rejected('任务内容为空');
    const active = this.active;
    if (input.targetId && (active?.job.id !== input.targetId || active.job.owner !== input.owner)) {
      return rejected('目标任务已变化，请重新确认');
    }
    if (active && active.job.owner !== input.owner) return rejected('其他 AI 会话正在运行');
    if (mode === 'steer') return this.steer(text);
    if (mode === 'queue' && active && this.queue.length >= MAX_QUEUED) return rejected('任务队列已满');

    let resolve!: (outcome: AgentTaskOutcome) => void;
    const completion = new Promise<AgentTaskOutcome>((finish) => { resolve = finish; });
    const job: Job = {
      id: `task-${++this.sequence}`, text, owner: input.owner, input, scope: this.port.scope(),
      completion, resolve,
    };
    let status: 'running' | 'queued' | 'replacing';
    if (!active) {
      status = 'running';
      this.start(job);
    } else if (mode === 'replace') {
      status = 'replacing';
      this.next?.resolve(cancelled);
      this.next = job;
      this.interrupt(active);
      this.publish();
    } else {
      status = 'queued';
      this.queue.push(job);
      this.publish();
    }
    return { status, taskId: job.id, completion: job.completion };
  }

  promote(id: string): AgentTaskReceipt {
    const index = this.queue.findIndex((job) => job.id === id);
    const job = this.queue[index];
    if (!job) return rejected('排队任务已不存在');
    if (!job.text.trim()) return rejected('带截图的任务不能转为引导');
    if (job.scope !== this.port.scope()) return rejected('任务的设备、工作流或权限已变化');
    if (job.owner !== this.active?.job.owner) return rejected('没有可以引导的当前任务');
    const receipt = this.steer(job.text);
    if (receipt.status === 'steering') {
      this.queue.splice(index, 1);
      job.resolve(cancelled);
      this.prunePause(job.owner);
      this.publish();
    }
    return receipt;
  }

  remove(id: string): void {
    let job: Job;
    if (this.next?.id === id) {
      job = this.next;
      this.next = null;
      this.paused.add(job.owner);
    } else {
      const index = this.queue.findIndex((job) => job.id === id);
      if (index < 0) return;
      job = this.queue.splice(index, 1)[0]!;
    }
    job.resolve(cancelled);
    this.prunePause(job.owner);
    this.publish();
  }

  resume(owner?: string): string | undefined {
    const head = this.queue.find((job) => job.owner === owner);
    if (!head) return '没有可继续的排队任务';
    if (head.scope !== this.port.scope()) return '任务的设备、工作流或权限已变化';
    if (this.active && this.active.job.owner !== owner) return '其他 AI 会话正在运行';
    if (this.active?.controller.signal.aborted) return '当前任务仍在停止';
    this.paused.delete(owner);
    if (!this.active) this.startNext(owner);
    this.publish();
  }

  stop(owner?: string, discard = false): void {
    const owns = (job: Job): boolean => owner === undefined || job.owner === owner;
    if (this.next && owns(this.next)) {
      this.paused.add(this.next.owner);
      this.next.resolve(cancelled);
      this.next = null;
    }
    this.queue = this.queue.filter((job) => {
      if (!owns(job)) return true;
      this.paused.add(job.owner);
      if (!discard) return true;
      job.resolve(cancelled);
      return false;
    });
    if (this.active && owns(this.active.job)) {
      this.paused.add(this.active.job.owner);
      this.interrupt(this.active);
    }
    for (const owner of this.paused) this.prunePause(owner);
    this.publish();
  }

  /** Conversation change detaches the old run's UI; its input lock still protects the device during cleanup. */
  reset(): void {
    this.stop(undefined, true);
    this.active = null;
    this.paused.clear();
    this.publish();
  }

  scopeChanged(): void {
    const scope = this.port.scope();
    if (this.next && this.next.scope !== scope) this.remove(this.next.id);
    for (const job of this.queue) if (job.scope !== scope) this.paused.add(job.owner);
    if (this.active && this.active.job.scope !== scope && this.active.steering.length) {
      this.paused.add(this.active.job.owner);
      this.interrupt(this.active);
    }
    this.publish();
  }

  private steer(text: string): AgentTaskReceipt {
    const active = this.active;
    if (!active || active.controller.signal.aborted || active.job.input.steerable === false) {
      return rejected('没有可以引导的当前任务');
    }
    if (active.job.scope !== this.port.scope()) return rejected('当前任务的设备、工作流或权限已变化');
    if (active.steering.length >= MAX_QUEUED) return rejected('待生效的引导已满');
    active.steering.push(text);
    active.preflight.abort();
    active.job.input.onSteer?.(text);
    this.publish();
    return { status: 'steering', taskId: active.job.id };
  }

  private interrupt(active: Active): void {
    if (active.controller.signal.aborted) return;
    active.controller.abort();
    active.preflight.abort();
    active.steering = [];
    this.port.interrupt();
  }

  private publish(): void {
    this.port.changed(this.snapshot());
  }

  private start(job: Job): void {
    this.prunePause(job.owner);
    const active: Active = { job, controller: new AbortController(), steering: [], preflight: new AbortController() };
    this.active = active;
    this.publish();
    void this.execute(active);
  }

  private async execute(active: Active): Promise<void> {
    const { job, controller } = active;
    let outcome: AgentTaskOutcome;
    let drained = false;
    try {
      job.input.onStart?.(job.id);
      outcome = await this.port.execute({
        ...item(job),
        images: job.input.images,
        pluginMode: job.input.pluginMode,
        delegated: job.input.delegated ?? false,
        signal: controller.signal,
        preflightSignal: () => active.preflight.signal,
        hasSteering: () => active.steering.length > 0,
        takeSteering: () => {
          const messages = active.steering;
          if (messages.length) {
            active.steering = [];
            active.preflight = new AbortController();
            if (this.active === active) this.publish();
          }
          return messages;
        },
      });
      drained = true;
      if (controller.signal.aborted) outcome = cancelled;
    } catch (error) {
      outcome = { status: 'failed', text: this.port.errorText(error) };
    }
    job.resolve(outcome);
    if (this.active !== active) return;
    this.active = null;
    if (this.next) {
      const next = this.next;
      this.next = null;
      if (drained && next.scope === this.port.scope()) {
        this.start(next);
        return;
      }
      next.resolve(cancelled);
    }
    if (outcome.status === 'completed') this.startNext(job.owner);
    else this.paused.add(job.owner);
    this.prunePause(job.owner);
    this.publish();
  }

  private prunePause(owner?: string): void {
    if (this.active && this.active.job.owner === owner && this.active.controller.signal.aborted) return;
    if (!this.queue.some((job) => job.owner === owner)) this.paused.delete(owner);
  }

  private startNext(owner?: string): void {
    if (this.paused.has(owner)) return;
    const index = this.queue.findIndex((job) => job.owner === owner);
    if (index < 0) return;
    if (this.queue[index]?.scope !== this.port.scope()) {
      this.paused.add(owner);
      return;
    }
    this.start(this.queue.splice(index, 1)[0]!);
  }
}
