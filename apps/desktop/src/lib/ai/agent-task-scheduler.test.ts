import { describe, expect, it, vi } from 'vitest';

import { AgentTaskScheduler, type AgentTaskOutcome, type AgentTaskReceipt, type AgentTaskRun } from './agent-task-scheduler';

const completed: AgentTaskOutcome = { status: 'completed', text: '完成' };
function fixture() {
  let scope = 'device-1';
  const runs: { task: AgentTaskRun; finish: (value: AgentTaskOutcome) => void }[] = [];
  const interrupt = vi.fn();
  const scheduler = new AgentTaskScheduler({
    scope: () => scope,
    execute: (task) => new Promise((finish) => runs.push({ task, finish })),
    interrupt,
    changed: vi.fn(),
    errorText: String,
  });
  return { scheduler, runs, interrupt, setScope: (next: string) => { scope = next; scheduler.scopeChanged(); } };
}

function accepted(receipt: AgentTaskReceipt) {
  if (receipt.status === 'rejected' || receipt.status === 'steering') throw new Error('预期已提交任务');
  return receipt;
}

describe('会话任务调度', () => {
  it('空闲立即执行，其余任务按 FIFO 执行', async () => {
    const { scheduler, runs } = fixture();
    const first = accepted(scheduler.submit({ text: 'A' }));
    const second = accepted(scheduler.submit({ text: 'B' }));
    const third = accepted(scheduler.submit({ text: 'C' }));
    expect(first.status).toBe('running');
    expect(second.status).toBe('queued');
    expect(third.status).toBe('queued');
    expect(runs).toHaveLength(1);
    runs[0]?.finish(completed);
    await first.completion;
    expect(runs[1]?.task.text).toBe('B');
    runs[1]?.finish(completed);
    await second.completion;
    expect(runs[2]?.task.text).toBe('C');
  });

  it('替换等待旧任务退出，连续替换只启动最后一项', async () => {
    const { scheduler, runs, interrupt } = fixture();
    const first = accepted(scheduler.submit({ text: 'A' }));
    const stale = accepted(scheduler.submit({ text: 'B', targetId: first.taskId }, 'replace'));
    const latest = accepted(scheduler.submit({ text: 'C', targetId: first.taskId }, 'replace'));
    expect(latest.status).toBe('replacing');
    expect(runs[0]?.task.signal.aborted).toBe(true);
    expect(interrupt).toHaveBeenCalledOnce();
    await expect(stale.completion).resolves.toMatchObject({ status: 'cancelled' });
    expect(runs).toHaveLength(1);
    runs[0]?.finish(completed);
    await expect(first.completion).resolves.toMatchObject({ status: 'cancelled' });
    expect(runs[1]?.task.id).toBe(latest.taskId);
  });

  it('引导补充当前运行而且只消费一次，队列可以转成引导', () => {
    const { scheduler, runs, interrupt } = fixture();
    const first = accepted(scheduler.submit({ text: 'A' }));
    const second = accepted(scheduler.submit({ text: 'B' }));
    const task = runs[0]!.task;
    const preflight = task.preflightSignal();
    expect(scheduler.promote(second.taskId)).toEqual({ status: 'steering', taskId: first.taskId });
    expect(scheduler.snapshot().queue).toEqual([]);
    expect(task.signal.aborted).toBe(false);
    expect(preflight.aborted).toBe(true);
    expect(task.takeSteering()).toEqual(['B']);
    expect(task.takeSteering()).toEqual([]);
    expect(interrupt).not.toHaveBeenCalled();
  });

  it('停止、失败和设备切换不会偷偷启动队列', async () => {
    const { scheduler, runs, setScope } = fixture();
    const first = accepted(scheduler.submit({ text: 'A' }));
    const second = accepted(scheduler.submit({ text: 'B' }));
    scheduler.stop();
    runs[0]?.finish(completed);
    await first.completion;
    expect(scheduler.snapshot().queue[0]?.paused).toBe(true);
    expect(runs).toHaveLength(1);

    setScope('device-2');
    expect(scheduler.resume()).toContain('已变化');
    const another = accepted(scheduler.submit({ text: 'new device' }));
    runs[1]?.finish(completed);
    await another.completion;
    expect(runs).toHaveLength(2);

    setScope('device-1');
    const manual = accepted(scheduler.submit({ text: 'manual' }));
    runs[2]?.finish({ status: 'failed', text: '失败' });
    await manual.completion;
    expect(scheduler.snapshot().queue[0]?.paused).toBe(true);
    expect(runs).toHaveLength(3);
    expect(scheduler.resume()).toBeUndefined();
    expect(runs[3]?.task.id).toBe(second.taskId);
  });

  it('执行期间切设备后再切回，也不自动续队', async () => {
    const { scheduler, runs, setScope } = fixture();
    const first = accepted(scheduler.submit({ text: 'A' }));
    scheduler.submit({ text: 'B' });
    setScope('device-2');
    setScope('device-1');
    runs[0]?.finish(completed);
    await first.completion;
    expect(runs).toHaveLength(1);
    expect(scheduler.snapshot().queue[0]?.paused).toBe(true);
  });

  it('文字队列暂停不影响后续电话通话的队列', async () => {
    const { scheduler, runs } = fixture();
    const first = accepted(scheduler.submit({ text: 'chat' }));
    scheduler.submit({ text: 'chat next' });
    scheduler.stop();
    runs[0]?.finish(completed);
    await first.completion;
    const call = accepted(scheduler.submit({ owner: 'phone', text: 'call' }));
    const next = accepted(scheduler.submit({ owner: 'phone', text: 'call next' }));
    expect(scheduler.snapshot().queue.map(({ paused }) => paused)).toEqual([true, false]);
    runs[1]?.finish(completed);
    await call.completion;
    expect(runs[2]?.task.id).toBe(next.taskId);
    expect(scheduler.snapshot().queue[0]?.text).toBe('chat next');
  });
});
