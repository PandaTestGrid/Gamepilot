import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RealtimeLoop, type RealtimeDependencies, type RealtimeFrame } from './realtime-loop';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function fixture(overrides: Partial<RealtimeDependencies> = {}) {
  const execute = vi.fn<RealtimeDependencies['execute']>(() => Promise.resolve('{"status":"ok"}'));
  const captureFresh = vi.fn<RealtimeDependencies['captureFresh']>((after) => Promise.resolve({
    image: 'data:image/jpeg;base64,FRESH', index: after.index + 1, ts: after.ts + 1,
  }));
  const continueTurn = vi.fn<RealtimeDependencies['continueTurn']>(() => Promise.resolve());
  const cancelActions = vi.fn<RealtimeDependencies['cancelActions']>(() => Promise.resolve());
  const report = vi.fn<RealtimeDependencies['report']>();
  const deps: RealtimeDependencies = {
    execute, captureFresh, continueTurn, cancelActions, report,
    frameBaseline: () => ({ index: 10, ts: 10 }), ...overrides,
  };
  return { loop: new RealtimeLoop(deps), execute, captureFresh, continueTurn, cancelActions, report };
}
async function microtasks(): Promise<void> { for (let index = 0; index < 12; index++) await Promise.resolve(); }

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(10_000); });
afterEach(() => { vi.useRealTimers(); });

describe('realtime bridge source-equivalent model-turn worker (realtime_bridge.py:518–629)', () => {
  it('serializes provider FC actions and counts one model turn, not each action', async () => {
    const first = deferred<string>();
    const f = fixture();
    f.execute.mockReturnValueOnce(first.promise);
    await f.loop.startGoal('open settings');
    const action1 = f.loop.enqueueTool('fc-1', 'tap_screen', '{"x":0.2,"y":0.3}');
    const action2 = f.loop.enqueueTool('fc-2', 'press_key', '{"key":"enter"}');
    const turn = f.loop.turnComplete();
    await microtasks();
    expect(f.execute).toHaveBeenCalledTimes(1);
    expect(f.captureFresh).not.toHaveBeenCalled();
    first.resolve('{"status":"ok"}');
    await Promise.all([action1, action2, turn]);
    expect(f.execute).toHaveBeenCalledTimes(2);
    expect(f.loop.steps).toBe(1);
    expect(f.captureFresh).toHaveBeenCalledOnce();
    expect(f.continueTurn).toHaveBeenCalledWith(
      { image: 'data:image/jpeg;base64,FRESH', index: 11, ts: 11 },
      '请以这张新画面核对当前目标。轮次 1/36；继续时输出所需动作，停止时输出 done 或 noop。不要重复上一轮已生效的操作。',
      expect.any(AbortSignal),
    );
  });

  it('executes complete streamed command lines before turnComplete, flushing an unterminated final line', async () => {
    const f = fixture();
    await f.loop.startGoal('click a button');
    f.loop.onTextDelta('click 250');
    await microtasks();
    expect(f.execute).not.toHaveBeenCalled();
    f.loop.onTextDelta(' 750\nsay "hello"\ndone "completed"');
    await microtasks();
    expect(f.execute).toHaveBeenCalledWith('command-1', 'tap_screen', '{"x":0.25,"y":0.75}', expect.any(AbortSignal));
    await f.loop.turnComplete();
    expect(f.continueTurn).not.toHaveBeenCalled();
    expect(f.report).toHaveBeenLastCalledWith({ phase: 'listening', status: 'completed', goal: 'click a button', steps: 1, activity: null, text: 'completed' });
    expect(f.loop.active).toBe(false);
  });

  it.each(['done', 'noop'] as const)('terminal FC %s closes the task without HTTP or continuation', async (name) => {
    const f = fixture();
    await f.loop.startGoal('return to desktop');
    await f.loop.enqueueTool('tap', 'tap_screen', '{"x":0.2,"y":0.3}');
    await f.loop.enqueueTool('terminal', name, '{"text":"completed"}');
    const ignored = await f.loop.enqueueTool('late', 'tap_screen', '{"x":0.4,"y":0.5}');
    expect(JSON.parse(ignored) as unknown).toMatchObject({ status: 'cancelled' });
    await f.loop.turnComplete();
    expect(f.execute).toHaveBeenCalledOnce();
    expect(f.captureFresh).not.toHaveBeenCalled();
    expect(f.continueTurn).not.toHaveBeenCalled();
    expect(f.report.mock.calls.some(([update]) => update.status === 'completed')).toBe(true);
    expect(f.cancelActions).toHaveBeenCalledTimes(2);
  });

  it('say remains nonterminal during streaming but a non-GUI model turn finishes Listening', async () => {
    const f = fixture();
    await f.loop.startGoal('hello');
    await f.loop.onCommand({ kind: 'say', text: 'hello', raw: 'say "hello"' });
    expect(f.loop.active).toBe(true);
    expect(f.report).toHaveBeenLastCalledWith({ phase: 'working', status: 'running', goal: 'hello', steps: 0, activity: 'Action', say: 'hello' });
    await f.loop.turnComplete();
    expect(f.execute).not.toHaveBeenCalled();
    expect(f.continueTurn).not.toHaveBeenCalled();
    expect(f.report).toHaveBeenLastCalledWith({ phase: 'listening', status: 'completed', goal: 'hello', steps: 1, activity: null, text: 'hello' });
  });

  it('an empty/ignored model turn finishes Listening like the original sentinel', async () => {
    const f = fixture();
    await f.loop.startGoal('question');
    f.loop.onTextDelta('# comment\n```\n');
    await f.loop.turnComplete();
    expect(f.execute).not.toHaveBeenCalled();
    expect(f.continueTurn).not.toHaveBeenCalled();
    expect(f.loop.steps).toBe(1);
    expect(f.loop.active).toBe(false);
  });

  it('deduplicates repeated FC ids in the same goal, but accepts reused ids after a new goal', async () => {
    const f = fixture();
    await f.loop.startGoal('first');
    const first = f.loop.enqueueTool('same', 'tap_screen', '{}');
    expect(f.loop.enqueueTool('same', 'tap_screen', '{}')).toBe(first);
    await first;
    expect(f.execute).toHaveBeenCalledOnce();
    await f.loop.startGoal('second');
    await f.loop.enqueueTool('same', 'tap_screen', '{}');
    expect(f.execute).toHaveBeenCalledTimes(2);
    expect(f.loop.steps).toBe(0);
  });

  it('keeps the original 36-turn ceiling with no extra invented time budget', async () => {
    const f = fixture();
    await f.loop.startGoal('play the game');
    for (let turn = 0; turn < 36; turn++) {
      await f.loop.enqueueTool(`fc-${turn}`, 'tap_screen', '{}');
      await f.loop.turnComplete();
      vi.setSystemTime(Date.now() + 120_001); // The bridge is bounded by model turns, not a 120-second policy.
    }
    expect(f.loop.steps).toBe(36);
    expect(f.execute).toHaveBeenCalledTimes(36);
    expect(f.continueTurn).toHaveBeenCalledTimes(35);
    expect(f.report).toHaveBeenLastCalledWith({ phase: 'listening', status: 'max_steps', goal: 'play the game', steps: 36, activity: null, text: 'max_steps' });
  });

  it('wait belongs to the GUI continuation path because excludes no wait verb from _NON_GUI_VERBS', async () => {
    const f = fixture();
    await f.loop.startGoal('wait for a dialog');
    const command = f.loop.onCommand({ kind: 'wait', ms: 100, raw: 'wait 0.1' });
    const end = f.loop.turnComplete();
    await vi.advanceTimersByTimeAsync(100);
    await Promise.all([command, end]);
    expect(f.execute).not.toHaveBeenCalled();
    expect(f.captureFresh).toHaveBeenCalledWith({ index: 10, ts: 10.1 }, expect.any(AbortSignal));
    expect(f.continueTurn).toHaveBeenCalledOnce();
  });

  it('does not invent platform conversions for logical move/open tools', async () => {
    const f = fixture();
    await f.loop.startGoal('open an application');
    await f.loop.enqueueTool('move', 'move_pointer', '{"x":0.4,"y":0.3}');
    await f.loop.enqueueTool('app', 'open_app', '{"app":"Settings"}');
    expect(f.execute.mock.calls.map(([, name]) => name)).toEqual(['move_pointer', 'open_app']);
    await f.loop.turnComplete();
    expect(f.continueTurn).toHaveBeenCalledOnce();
  });

  it('failed action results never produce completed or continue into further queued device actions', async () => {
    const f = fixture();
    f.execute.mockResolvedValueOnce('{"status":"error","message":"input rejected"}');
    await f.loop.startGoal('click');
    const first = f.loop.enqueueTool('one', 'tap_screen', '{}');
    const second = f.loop.enqueueTool('two', 'tap_screen', '{}');
    await Promise.all([first, second, f.loop.turnComplete()]);
    expect(f.execute).toHaveBeenCalledOnce();
    expect(f.continueTurn).not.toHaveBeenCalled();
    expect(f.report.mock.calls.some(([update]) => update.status === 'completed')).toBe(false);
    expect(f.report).toHaveBeenLastCalledWith({ phase: 'error', status: 'failed', goal: 'click', steps: 1, activity: null, text: '{"status":"error","message":"input rejected"}' });
  });

  it('thrown executor errors fail closed rather than mimicking original false-completion behavior', async () => {
    const f = fixture();
    f.execute.mockRejectedValueOnce(new Error('device lost'));
    await f.loop.startGoal('click');
    await f.loop.enqueueTool('one', 'tap_screen', '{}');
    await f.loop.turnComplete();
    expect(f.continueTurn).not.toHaveBeenCalled();
    expect(f.report.mock.calls.some(([update]) => update.status === 'completed')).toBe(false);
    expect(f.loop.active).toBe(false);
  });

  it('rejects stale post-action screenshots instead of falling back to the old frame', async () => {
    const f = fixture();
    f.captureFresh.mockResolvedValueOnce({ image: 'OLD', index: 10, ts: 10 });
    await f.loop.startGoal('click');
    await f.loop.enqueueTool('one', 'tap_screen', '{}');
    await f.loop.turnComplete();
    expect(f.continueTurn).not.toHaveBeenCalled();
    expect(f.report.mock.calls.some(([update]) => update.status === 'failed')).toBe(true);
    expect(f.report.mock.calls.some(([update]) => update.status === 'completed')).toBe(false);
  });

  it('cancel invalidates in-flight results and queued actions before waiting for release/drain', async () => {
    const actor = deferred<string>();
    const f = fixture();
    f.execute.mockReturnValueOnce(actor.promise);
    await f.loop.startGoal('old');
    const old = f.loop.enqueueTool('old', 'tap_screen', '{}');
    const queued = f.loop.enqueueTool('queued', 'tap_screen', '{}');
    const oldTurn = f.loop.turnComplete();
    await microtasks();
    const stopping = f.loop.cancel('user_stop');
    expect(f.execute.mock.calls[0]?.[3].aborted).toBe(true);
    expect(f.loop.active).toBe(false);
    actor.resolve('{"status":"ok"}');
    await Promise.all([old, queued, oldTurn, stopping]);
    expect(f.execute).toHaveBeenCalledOnce();
    expect(f.continueTurn).not.toHaveBeenCalled();
    expect(f.report.mock.calls.some(([update]) => update.status === 'completed')).toBe(false);
    expect(f.report).toHaveBeenLastCalledWith({ phase: 'paused', status: 'cancelled', goal: 'old', steps: 0, activity: null, text: 'user_stop' });
  });

  it('a new goal drains the old actor and release before any new write', async () => {
    const actor = deferred<string>();
    const release = deferred<void>();
    const f = fixture();
    f.execute.mockReturnValueOnce(actor.promise);
    f.cancelActions.mockResolvedValueOnce(undefined).mockReturnValueOnce(release.promise);
    await f.loop.startGoal('old');
    const old = f.loop.enqueueTool('old', 'tap_screen', '{}');
    await microtasks();
    const starting = f.loop.startGoal('new');
    const next = f.loop.enqueueTool('new', 'press_key', '{"key":"enter"}');
    await microtasks();
    expect(f.execute).toHaveBeenCalledOnce();
    actor.resolve('{"status":"ok"}');
    await microtasks();
    expect(f.execute).toHaveBeenCalledOnce();
    release.resolve();
    await Promise.all([old, starting, next]);
    expect(f.execute).toHaveBeenCalledTimes(2);
    expect(f.loop.goalText).toBe('new');
    expect(f.loop.steps).toBe(0);
  });

  it('late capture from a cancelled turn cannot send a continuation or overwrite the new goal', async () => {
    const capture = deferred<RealtimeFrame>();
    const f = fixture();
    f.captureFresh.mockReturnValueOnce(capture.promise);
    await f.loop.startGoal('old');
    await f.loop.enqueueTool('one', 'tap_screen', '{}');
    const end = f.loop.turnComplete();
    await microtasks();
    await f.loop.startGoal('new');
    capture.resolve({ image: 'OLD_GOAL_FRAME', index: 11, ts: 11 });
    await end;
    expect(f.continueTurn).not.toHaveBeenCalled();
    expect(f.loop.goalText).toBe('new');
    expect(f.report.mock.calls.filter(([update]) => update.goal === 'new').at(-1)?.[0].status).toBe('running');
  });

  it('deduplicates repeated turnComplete sentinels and releases held input before close resolves', async () => {
    const release = deferred<void>();
    const f = fixture();
    await f.loop.startGoal('question');
    f.cancelActions.mockReturnValueOnce(release.promise);
    const finish = f.loop.turnComplete();
    await microtasks();
    await f.loop.turnComplete();
    expect(f.loop.steps).toBe(1);
    let finished = false;
    void finish.then(() => { finished = true; });
    await microtasks();
    expect(finished).toBe(false);
    release.resolve();
    await finish;
    expect(finished).toBe(true);
    await f.loop.close();
    await expect(f.loop.startGoal('cannot reopen')).rejects.toThrow('已关闭');
  });

  it('close aborts an active writer immediately but resolves only after actor and release settle', async () => {
    const actor = deferred<string>();
    const release = deferred<void>();
    const f = fixture();
    f.execute.mockReturnValueOnce(actor.promise);
    await f.loop.startGoal('active goal');
    const action = f.loop.enqueueTool('active', 'key_down', '{"key":"w"}');
    await microtasks();
    f.cancelActions.mockReturnValueOnce(release.promise);
    const closing = f.loop.close();
    let closed = false;
    void closing.then(() => { closed = true; });
    expect(f.execute.mock.calls[0]?.[3].aborted).toBe(true);
    actor.resolve('{"status":"ok"}');
    await microtasks();
    expect(closed).toBe(false);
    release.resolve();
    await Promise.all([closing, action]);
    expect(closed).toBe(true);
    expect(f.report.mock.calls.some(([update]) => update.status === 'completed')).toBe(false);
    expect(await f.loop.enqueueTool('late', 'tap_screen', '{}')).toContain('cancelled');
  });

  it('never delegates/escalates to an HTTP planner', async () => {
    const f = fixture();
    await f.loop.startGoal('complex task');
    await f.loop.onCommand({ kind: 'escalate', text: 'need help', raw: 'escalate "need help"' });
    await f.loop.turnComplete();
    expect(f.execute).not.toHaveBeenCalled();
    expect(f.continueTurn).not.toHaveBeenCalled();
    expect(f.report.mock.calls.some(([update]) => update.status === 'completed')).toBe(false);
    expect(f.loop.active).toBe(false);
  });

  it('a post-action capture failure pauses execution without old-frame fallback or false completion', async () => {
    const f = fixture();
    f.captureFresh.mockRejectedValueOnce(new Error('no fresh frame'));
    await f.loop.startGoal('click');
    await f.loop.enqueueTool('one', 'tap_screen', '{}');
    await f.loop.turnComplete();
    expect(f.continueTurn).not.toHaveBeenCalled();
    expect(f.report).toHaveBeenLastCalledWith({ phase: 'error', status: 'failed', goal: 'click', steps: 1, activity: null, text: 'no fresh frame' });
  });

  it('a failed continuation cannot leave an active task or fabricate completion', async () => {
    const f = fixture();
    f.continueTurn.mockRejectedValueOnce(new Error('provider closed'));
    await f.loop.startGoal('click');
    await f.loop.enqueueTool('one', 'tap_screen', '{}');
    await f.loop.turnComplete();
    expect(f.loop.active).toBe(false);
    expect(f.report.mock.calls.some(([update]) => update.status === 'completed')).toBe(false);
    expect(f.report).toHaveBeenLastCalledWith({ phase: 'error', status: 'failed', goal: 'click', steps: 1, activity: null, text: 'provider closed' });
  });

  it('malformed command lines fail safely without executing subsequent actions', async () => {
    const f = fixture();
    await f.loop.startGoal('click');
    f.loop.onTextDelta('unknown_dangerous_command\nclick 250 750\n');
    await f.loop.turnComplete();
    expect(f.execute).not.toHaveBeenCalled();
    expect(f.report.mock.calls.some(([update]) => update.status === 'failed')).toBe(true);
    expect(f.report.mock.calls.some(([update]) => update.status === 'completed')).toBe(false);
  });

  it('a failed release during handoff rejects the new goal instead of opening another device writer', async () => {
    const f = fixture();
    f.cancelActions.mockRejectedValueOnce(new Error('release failed'));
    await expect(f.loop.startGoal('new goal')).rejects.toThrow('release failed');
    expect(f.loop.active).toBe(false);
    const ignored = await f.loop.enqueueTool('late', 'tap_screen', '{}');
    expect(JSON.parse(ignored) as unknown).toMatchObject({ status: 'cancelled' });
    expect(f.execute).not.toHaveBeenCalled();
  });

  it('unknown/hallucinated tool capabilities are not sent to a device writer', async () => {
    const f = fixture();
    await f.loop.startGoal('task');
    const result = await f.loop.enqueueTool('danger', 'delegate_task', '{"message":"do it"}');
    expect(JSON.parse(result) as unknown).toMatchObject({ status: 'error' });
    await f.loop.turnComplete();
    expect(f.execute).not.toHaveBeenCalled();
    expect(f.report.mock.calls.some(([update]) => update.status === 'completed')).toBe(false);
  });
});

describe('realtime overlay ink', () => {
  it('allows draw_on_screen as a zero-click overlay tool and keeps the turn alive for follow-up marks', async () => {
    const f = fixture();
    await f.loop.startGoal('圈出手机');
    const content = await f.loop.enqueueTool('draw-1', 'draw_on_screen', '{"shape":"circle","cx":0.5,"cy":0.5,"r":0.1}');
    expect(JSON.parse(content) as unknown).toMatchObject({ status: 'ok' });
    expect(f.execute).toHaveBeenCalledWith('draw-1', 'draw_on_screen', '{"shape":"circle","cx":0.5,"cy":0.5,"r":0.1}', expect.any(AbortSignal));
    await f.loop.turnComplete();
    expect(f.captureFresh).toHaveBeenCalledOnce();
    expect(f.continueTurn).toHaveBeenCalledOnce();
    expect(f.loop.active).toBe(true);
    await f.loop.enqueueTool('done', 'done', '{"text":"已圈出"}');
    await f.loop.turnComplete();
    expect(f.loop.active).toBe(false);
    expect(f.report.mock.calls.some(([update]) => update.status === 'completed')).toBe(true);
  });

  it('routes streamed ink command lines to the overlay callback instead of device execution', async () => {
    const ink = vi.fn(() => Promise.resolve('{"status":"ok","shape":"circle"}'));
    const f = fixture({ ink });
    await f.loop.startGoal('圈出手机');
    f.loop.onTextDelta('circle 500 500 100 color=amber\n');
    await microtasks();
    expect(ink).toHaveBeenCalledWith(expect.objectContaining({ shape: 'circle', cx: 0.5, cy: 0.5, r: 0.1, color: 'amber' }));
    expect(f.execute).not.toHaveBeenCalled();
    await f.loop.turnComplete();
    expect(f.captureFresh).toHaveBeenCalledOnce();
    expect(f.continueTurn).toHaveBeenCalledOnce();
    expect(f.loop.active).toBe(true);
    await f.loop.enqueueTool('done', 'done', '{"text":"已圈出"}');
    await f.loop.turnComplete();
    expect(f.loop.active).toBe(false);
  });
});
