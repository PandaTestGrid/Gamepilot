import { beforeEach, describe, expect, it, vi } from 'vitest';
import { submitLiveAutomationInput } from './live-automation-input';
import { LiveTaskRunner } from './live-task-runner';

const mocks = vi.hoisted(() => ({ instruction: vi.fn(), interrupt: vi.fn(), suspend: vi.fn(), caption: vi.fn(), goal: vi.fn(() => '上一个目标') }));
vi.mock('@/lib/rpc', () => ({ liveVideoInstruction: mocks.instruction, liveVideoInterrupt: mocks.interrupt }));
vi.mock('./dual-brain', () => ({ currentDualBrainGoal: mocks.goal, noteDualBrainCaption: mocks.caption, suspendDualBrainGoal: mocks.suspend }));
vi.mock('./live-task-runner', () => ({ LiveTaskRunner: class {
  readonly heldLabel = null;
  readonly stopAndDrain = vi.fn(() => Promise.resolve());
  readonly acceptInstruction = vi.fn();
  readonly requestTask = vi.fn();
}, taskCommand: (text: string) => ({ '停止': 'stop', '暂停': 'pause', '继续': 'resume', '进度': 'status' }[text] ?? null) }));

beforeEach(() => { vi.clearAllMocks(); mocks.interrupt.mockResolvedValue({ ok: true }); mocks.instruction.mockResolvedValue({ ok: true }); });
function input(text: string) {
  const runner = new LiveTaskRunner(() => undefined);
  const observed = runner as unknown as { readonly stopAndDrain: ReturnType<typeof vi.fn>; readonly requestTask: ReturnType<typeof vi.fn> };
  return { sessionId: 'live-1', text, runner, observed, current: () => true, interruptOutput: vi.fn(), report: vi.fn() };
}

describe('实时双工与单工同义的直接目标入口', () => {
  it('文字发送失败保持暂停，不开放旧目标执行', async () => {
    const call = input('新目标');
    mocks.instruction.mockRejectedValueOnce(new Error('发送失败'));
    await expect(submitLiveAutomationInput(call)).rejects.toThrow('发送失败');
    expect(mocks.caption).not.toHaveBeenCalled();
    expect(call.observed.stopAndDrain).toHaveBeenCalledTimes(2);
    expect(call.observed.requestTask).not.toHaveBeenCalled();
  });

  it('文字先释放旧动作，再进入实时模型而非后台Agent', async () => {
    const call = input('打开设置关闭蓝牙');
    await submitLiveAutomationInput(call);
    expect(call.observed.stopAndDrain).toHaveBeenCalled();
    expect(mocks.caption).toHaveBeenCalledWith({ text: call.text, final: true });
    expect(mocks.instruction).toHaveBeenCalledWith('live-1', call.text);
    expect(call.observed.requestTask).not.toHaveBeenCalled();
  });
  it('停止不派发新目标或后台任务', async () => {
    const call = input('停止');
    await submitLiveAutomationInput(call);
    expect(mocks.suspend).toHaveBeenCalled();
    expect(call.observed.stopAndDrain).toHaveBeenCalled();
    expect(mocks.instruction).not.toHaveBeenCalled();
    expect(call.observed.requestTask).not.toHaveBeenCalled();
  });
  it('明确继续使用原目标并仍不委派', async () => {
    const call = input('继续');
    await submitLiveAutomationInput(call);
    expect(mocks.instruction).toHaveBeenCalledWith('live-1', '上一个目标');
    expect(call.observed.requestTask).not.toHaveBeenCalled();
  });
  it('用户已换目标时不投递迟到的文字', async () => {
    const call = { ...input('旧目标'), current: () => false };
    await submitLiveAutomationInput(call);
    expect(mocks.instruction).not.toHaveBeenCalled();
    expect(mocks.interrupt).not.toHaveBeenCalled();
  });
});
