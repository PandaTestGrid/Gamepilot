import { describe, expect, it, vi } from 'vitest';
import { HttpAutomation, type HttpAutomationDependencies, type AutomationFrame } from './http-automation';
import type { FastOutcome } from './http-automation';

const frame = (index = 1, ts = index): AutomationFrame => ({ index, ts, dataUrl: 'data:image/jpeg;base64,FRAME' });
const verified = { decision: 'complete' as const, taskCompleted: true, nextStep: '', reason: '画面确认完成' };
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((yes) => { resolve = yes; }); return { promise, resolve }; }
function setup(overrides: Partial<HttpAutomationDependencies> = {}) {
  const report = vi.fn<HttpAutomationDependencies['report']>();
  const cancelActions = vi.fn(() => Promise.resolve());
  const capture = vi.fn(() => Promise.resolve(frame()));
  const execute = vi.fn(() => Promise.resolve({ content: '{"status":"ok"}', after: frame(5, 20) }));
  const slow = vi.fn<HttpAutomationDependencies['slow']>((input) => Promise.resolve(input.trigger === 'verify' ? verified : { decision: 'none', taskCompleted: false, nextStep: '', reason: '' }));
  const fast = vi.fn<HttpAutomationDependencies['fast']>(() => Promise.resolve({ kind: 'done', text: '' }));
  const deps = { report, cancelActions, capture, execute, slow, fast, ...overrides };
  return { runtime: new HttpAutomation(deps), deps, report, cancelActions, capture, execute, slow, fast };
}

async function action(input: Parameters<HttpAutomationDependencies['fast']>[0]): Promise<FastOutcome> {
  return { kind: 'action', tool: 'tap_screen', content: await input.execute('tap_screen', '{"x":0.2,"y":0.3}') };
}

describe('HTTP 单工快慢脑直接动作闭环', () => {
  it('动作后的 done 必须等待慢脑验收而非自动完成', async () => {
    const check = deferred<typeof verified>();
    const s = setup({ slow: (input) => input.trigger === 'verify' ? check.promise : Promise.resolve({ decision: 'none', taskCompleted: false, nextStep: '', reason: '' }) });
    s.fast.mockImplementationOnce(action).mockResolvedValueOnce({ kind: 'done', text: '' });
    const work = s.runtime.submit('打开设置');
    await vi.waitFor(() => expect(s.report).toHaveBeenCalledWith({ phase: 'thinking', activity: '慢脑验收中', slow: 'thinking' }));
    expect(s.report.mock.calls.some(([value]) => value.assistant === '画面确认完成')).toBe(false);
    check.resolve(verified);
    await work;
    expect(s.report).toHaveBeenCalledWith({ phase: 'listening', activity: null, assistant: '画面确认完成' });
    expect(s.cancelActions).toHaveBeenCalled();
  });

  it('动作后 answer 也不能绕过慢脑验收并需释放输入', async () => {
    const s = setup();
    s.fast.mockImplementationOnce(action).mockResolvedValueOnce({ kind: 'answer', text: '我完成了' });
    await s.runtime.submit('打开设置');
    expect(s.execute).toHaveBeenCalledTimes(1);
    expect(s.slow.mock.calls.some(([value]) => value.trigger === 'verify')).toBe(true);
    expect(s.report.mock.calls.some(([value]) => value.assistant === '我完成了')).toBe(false);
    expect(s.cancelActions.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('无设备动作的纯 say/done 直接回答，不额外调用慢脑', async () => {
    const s = setup();
    s.fast.mockResolvedValueOnce({ kind: 'answer', text: '你好' }).mockResolvedValueOnce({ kind: 'done', text: '已完成设置' });
    await s.runtime.submit('你好');
    expect(s.execute).not.toHaveBeenCalled();
    expect(s.slow).not.toHaveBeenCalled();
    expect(s.report).toHaveBeenCalledWith({ phase: 'listening', activity: null });
    expect(s.cancelActions).toHaveBeenCalled();
    await s.runtime.submit('改好了吗');
    expect(s.slow).not.toHaveBeenCalled();
    expect(s.report).toHaveBeenCalledWith({ phase: 'listening', activity: null, assistant: '已完成设置' });
    expect(s.cancelActions.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('动作回执后的时间/帧号屏障传给下一次截图和慢脑', async () => {
    const s = setup();
    s.fast.mockImplementationOnce(action).mockResolvedValueOnce({ kind: 'done', text: '' });
    await s.runtime.submit('点设置');
    expect(s.capture).toHaveBeenCalledWith(expect.any(AbortSignal), frame(5, 20));
    const requests = s.capture.mock.calls as unknown as Array<[AbortSignal, AutomationFrame | undefined]>;
    expect(requests.filter(([, after]) => after?.ts === 20)).toHaveLength(1);
    expect(s.slow.mock.calls[0]?.[0].frame).toEqual(frame());
  });

  it('暂停会取消旧 fast，迟到动作没有执行权限', async () => {
    const late = deferred<FastOutcome>();
    let old!: Parameters<HttpAutomationDependencies['fast']>[0];
    const s = setup({ fast: (input) => { old = input; return late.promise; } });
    const work = s.runtime.submit('点设置');
    await vi.waitFor(() => expect(old).toBeDefined());
    s.runtime.pause();
    await expect(old.execute('tap_screen', '{}')).rejects.toMatchObject({ name: 'AbortError' });
    late.resolve({ kind: 'done', text: '' });
    await work;
    expect(s.execute).not.toHaveBeenCalled();
    expect(s.report).toHaveBeenCalledWith({ phase: 'paused', activity: null, feedback: '已暂停' });
  });

  it('新目标必须等待旧释放完成，且丢弃旧结果', async () => {
    const release = deferred<void>();
    const s = setup();
    s.cancelActions.mockResolvedValueOnce(undefined).mockReturnValueOnce(release.promise);
    const old = deferred<FastOutcome>();
    s.fast.mockReturnValueOnce(old.promise).mockResolvedValueOnce({ kind: 'answer', text: '新目标' });
    const first = s.runtime.submit('旧目标');
    await vi.waitFor(() => expect(s.fast).toHaveBeenCalledTimes(1));
    const second = s.runtime.submit('新目标');
    await Promise.resolve();
    expect(s.fast).toHaveBeenCalledTimes(1);
    release.resolve();
    await second;
    old.resolve({ kind: 'answer', text: '旧结果' });
    await first;
    expect(s.report.mock.calls.some(([value]) => value.assistant === '旧结果')).toBe(false);
  });

  it('慢脑认为需要确认时暂停，不虚报完成', async () => {
    const s = setup({ slow: () => Promise.resolve({ decision: 'none', taskCompleted: false, nextStep: '', reason: '需要用户确认' }) });
    s.fast.mockResolvedValue({ kind: 'noop', text: '' });
    await s.runtime.submit('改设置');
    expect(s.report).toHaveBeenCalledWith({ phase: 'paused', activity: null, feedback: '需要用户确认' });
  });

  it('没有新画面时停止，不执行第二次动作', async () => {
    const s = setup();
    s.fast.mockImplementation(action);
    s.capture.mockImplementation((_signal?: AbortSignal, after?: AutomationFrame) => after ? Promise.reject(new Error('没有动作后新帧')) : Promise.resolve(frame()));
    await s.runtime.submit('点设置');
    expect(s.execute).toHaveBeenCalledTimes(1);
    expect(s.report).toHaveBeenCalledWith({ phase: 'error', activity: null, feedback: '没有动作后新帧' });
  });

  it('动作预算为零时不会派发任何快脑动作', async () => {
    const s = setup({ maxActions: 0 });
    await s.runtime.submit('点设置');
    expect(s.fast).not.toHaveBeenCalled();
    expect(s.execute).not.toHaveBeenCalled();
    expect(s.report).toHaveBeenCalledWith({ phase: 'paused', activity: null, feedback: '本轮操作预算已用完，尚未确认完成' });
  });

  it('passes live partial speech into the next fast and slow prompts while a device action is running', async () => {
    const gesture = deferred<{ content: string; after: AutomationFrame }>();
    const notes: string[] = [];
    const execute = vi.fn(() => gesture.promise);
    const s = setup({ execute });
    s.fast.mockImplementationOnce(async (input) => {
      notes.push(input.note ?? '');
      return { kind: 'action', tool: 'tap_screen', content: await input.execute('tap_screen', '{}') };
    }).mockImplementationOnce((input) => {
      notes.push(input.note ?? '');
      return Promise.resolve({ kind: 'done', text: '' });
    });
    s.slow.mockImplementation((input) => {
      notes.push(input.note ?? '');
      return Promise.resolve({ decision: 'complete', taskCompleted: true, nextStep: '', reason: 'ok' });
    });
    const work = s.runtime.submit('打开设置');
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1));
    expect(await s.runtime.partial('我改主意了，先看蓝牙')).toBe(false);
    gesture.resolve({ content: '{"status":"ok"}', after: frame(5, 20) });
    await work;
    expect(notes[1]).toContain('用户正在说话（未定稿）：我改主意了，先看蓝牙');
    expect(notes[2]).toContain('用户正在说话（未定稿）：我改主意了，先看蓝牙');
  });
});
