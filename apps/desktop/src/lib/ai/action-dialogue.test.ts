import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiChatEventPayload, AiChatMessageParam } from '@/lib/rpc';
import type { chatOnce } from './ai-chat-once';
import { ActionDialogue, type ActionDialogueOptions } from './action-dialogue';
import type { HistoryRecorder } from './history-archive';
import type { AutomationHistoryEventInput } from '@/lib/rpc';
import { HttpAutomation, type AutomationFrame, type HttpAutomationDependencies, type ReviewInput } from './http-automation';

const mocks = vi.hoisted(() => ({ chat: vi.fn<typeof chatOnce>() }));
vi.mock('./ai-chat-once', () => ({ chatOnce: mocks.chat }));

type Request = Parameters<typeof chatOnce>[0] & { readonly automationMode?: string };
type Mode = 'fast' | 'reflect' | 'rescue' | 'prefill';
interface Script { readonly mode: Mode; readonly content: string; readonly chunks?: readonly string[]; readonly pending?: Promise<AiChatEventPayload> }
const model = { baseUrl: 'https://vision.example/v1', apiKey: 'fixture-key', model: 'fixture-vision' };
const complete = JSON.stringify({ task_completed: true, should_continue: false, next_action_plan: '' });
const continueWith = (plan: string) => JSON.stringify({ task_completed: false, should_continue: true, next_action_plan: plan });
const frame = (index: number): AutomationFrame => ({ dataUrl: `data:image/jpeg;base64,FRAME-${index}`, index, ts: index });
const payload = (content: string): AiChatEventPayload => ({ requestId: 'fixture', kind: 'done', content });
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((yes) => { resolve = yes; }); return { resolve, promise }; }
function serialized(messages: readonly AiChatMessageParam[]): string { return JSON.stringify(messages); }
function requests(): Request[] { return mocks.chat.mock.calls.map(([request]) => request as Request); }

function scripted(scripts: readonly Script[], events: string[] = []) {
  const queue = [...scripts];
  mocks.chat.mockImplementation((request, options) => {
    const mode = (request as Request).automationMode;
    // Background prefix prefill can race with the next fast/reflect request; match it by
    // mode (and let a fast request overtake a pending prefill) without relaxing other ordering.
    let index = 0;
    if (queue[0]?.mode !== mode && (mode === 'prefill' || queue[0]?.mode === 'prefill')) {
      const match = queue.findIndex((item) => item.mode === mode);
      if (match >= 0) index = match;
    }
    const [step] = queue.splice(index, 1);
    if (!step) return Promise.reject(new Error('Fixture request budget exhausted'));
    expect(mode).toBe(step.mode);
    events.push(`model:${mode}`);
    for (const content of step.chunks ?? []) options?.onDelta?.({ requestId: 'fixture', kind: 'delta', content });
    return step.pending ?? Promise.resolve(payload(step.content));
  });
  return queue;
}

function integration(overrides: Partial<HttpAutomationDependencies> = {}, dialogueOptions: ActionDialogueOptions = {}) {
  const dialogue = new ActionDialogue(model, 'android', dialogueOptions);
  const events: string[] = [];
  let index = 0;
  const capture = vi.fn<HttpAutomationDependencies['capture']>((signal, after) => {
    if (signal.aborted) return Promise.reject(new DOMException('cancelled', 'AbortError'));
    index = Math.max(index + 1, Math.ceil((after?.index ?? 0) + 1), Math.ceil((after?.ts ?? 0) + 1));
    events.push(`frame:${index}`);
    return Promise.resolve(frame(index));
  });
  const execute = vi.fn<HttpAutomationDependencies['execute']>((tool, json, signal) => {
    if (signal.aborted) return Promise.reject(new DOMException('cancelled', 'AbortError'));
    events.push(`device:${tool}`);
    return Promise.resolve({ content: `{"status":"ok","result":${JSON.stringify(json)}}`, after: frame(index) });
  });
  const cancelActions = vi.fn<HttpAutomationDependencies['cancelActions']>(() => { events.push('release'); return Promise.resolve(); });
  const report = vi.fn<HttpAutomationDependencies['report']>();
  const fast = vi.fn<HttpAutomationDependencies['fast']>((input) => dialogue.fast(input));
  const slow = vi.fn<HttpAutomationDependencies['slow']>((input) => dialogue.review(input));
  const deps = { capture, execute, cancelActions, report, fast, slow, ...overrides };
  return { runtime: new HttpAutomation(deps), dialogue, events, capture, execute, cancelActions, report, fast, slow };
}

beforeEach(() => { vi.clearAllMocks(); });

describe('HTTP real scheduler + plain-line dialogue + shared memory', () => {
  it('runs fast actions with post-action frames, reflects only when the burst ends, brings plans back to fast and finally completes', async () => {
    const s = integration();
    const plan = '点击确认按钮，再核对蓝牙已关闭';
    const remaining = scripted([
      { mode: 'fast', content: 'click 100 200\n' },
      { mode: 'fast', content: 'type "蓝牙"\n' },
      { mode: 'fast', content: 'done "设置已找到"\n' },
      { mode: 'reflect', content: continueWith(plan) },
      { mode: 'fast', content: 'press enter\n' },
      { mode: 'fast', content: 'done "请复核"\n' },
      { mode: 'reflect', content: complete },
    ], s.events);
    await s.runtime.submit('打开设置关闭蓝牙');
    expect(remaining).toHaveLength(0);
    expect(requests().map((request) => request.automationMode)).toEqual(['fast', 'fast', 'fast', 'reflect', 'fast', 'fast', 'reflect']);
    expect(s.execute.mock.calls.map(([tool]) => tool)).toEqual(['tap_screen', 'type_text', 'press_key']);
    const firstReview = s.events.indexOf('model:reflect');
    expect(s.events.slice(0, firstReview).filter((event) => event.startsWith('device:'))).toHaveLength(2);
    expect(s.capture.mock.calls.filter(([, after]) => after !== undefined)).toHaveLength(3);
    expect(serialized(requests()[4]!.messages)).toContain(`后续计划：${plan}`);
    expect(s.slow).toHaveBeenCalledTimes(2);
    expect(s.report).toHaveBeenCalledWith({ phase: 'listening', activity: null, feedback: '已完成' });
    for (const request of requests()) {
      expect(request.tools).toBeUndefined();
      expect(request.baseUrl).toBe(model.baseUrl);
      expect(request.model).toBe(model.model);
      expect(request.maxTokens).toBe(request.automationMode === 'fast' ? 768 : 6144);
      expect(request.reasoningEffort).toBe(request.automationMode === 'fast' ? 'off' : 'low');
    }
    // Both decoding policies retain the same committed prefix, not independently constructed prompts.
    const initial = requests()[0]!.messages;
    for (const request of requests().slice(1)) expect(request.messages.slice(0, initial.length)).toEqual(initial);
    expect(requests()[3]!.messages[0]).toEqual(requests()[0]!.messages[0]);
  });

  it('does not start a parallel slow brain at goal launch, and executes a streamed action before model EOS', async () => {
    const eos = deferred<AiChatEventPayload>();
    const s = integration();
    scripted([
      { mode: 'fast', content: '', chunks: ['click 100 200\n'], pending: eos.promise },
      { mode: 'fast', content: 'done "ready"\n' },
      { mode: 'reflect', content: complete },
    ], s.events);
    const work = s.runtime.submit('打开设置');
    await vi.waitFor(() => expect(s.execute).toHaveBeenCalledTimes(1));
    expect(requests().map((request) => request.automationMode)).toEqual(['fast']);
    expect(s.slow).not.toHaveBeenCalled();
    expect(s.capture).toHaveBeenCalledTimes(1);
    eos.resolve(payload('click 100 200\n'));
    await work;
    expect(requests().map((request) => request.automationMode)).toEqual(['fast', 'fast', 'reflect']);
  });

  it('streaming say is nonterminal and a following done still waits for verification after a GUI action', async () => {
    const s = integration();
    scripted([
      { mode: 'fast', content: 'click 100 200\n' },
      { mode: 'fast', content: 'say "已找到设置"\ndone "ready"\n', chunks: ['say "已找', '到设置"\n', 'done "ready"\n'] },
      { mode: 'reflect', content: complete },
    ]);
    await s.runtime.submit('请找到设置');
    expect(s.execute).toHaveBeenCalledTimes(1);
    expect(s.slow).toHaveBeenCalledTimes(1);
    expect(s.report.mock.calls.filter(([update]) => update.assistant === '已找到设置')).toHaveLength(1);
    expect(serialized(requests()[2]!.messages)).toContain('say \\"已找到设置\\"');
    expect(serialized(requests()[2]!.messages)).toContain('done \\"ready\\"');
  });

  it('plain conversational fast output falls back to speech instead of a malformed-action error', async () => {
    const s = integration();
    scripted([{ mode: 'fast', content: '当然可以！你想让我做什么？\n' }]);
    await s.runtime.submit('你能做什么');
    expect(s.slow).not.toHaveBeenCalled();
    expect(s.execute).not.toHaveBeenCalled();
    expect(s.report.mock.calls.filter(([update]) => update.assistant === '当然可以！你想让我做什么？')).toHaveLength(1);
  });

  it('recovers JSON or structured fast output as speech and records the raw payload', async () => {
    const appended: AutomationHistoryEventInput[] = [];
    const history: HistoryRecorder = {
      append: vi.fn((event: AutomationHistoryEventInput) => { appended.push(event); }),
      recall: vi.fn(() => Promise.resolve({ frames: [], text: '' })),
      flush: () => Promise.resolve(), close: () => Promise.resolve(),
    };
    const s = integration({}, { history });
    scripted([{ mode: 'fast', content: '{"say":"好的，我来帮你操作。"}\n' }]);
    await s.runtime.submit('帮我操作一下');
    expect(s.execute).not.toHaveBeenCalled();
    expect(s.report.mock.calls.filter(([update]) => update.assistant === '好的，我来帮你操作。')).toHaveLength(1);
    expect(s.report.mock.calls.some(([update]) => update.phase === 'error')).toBe(false);
    let fast = appended.filter((event) => event.kind === 'fast_assistant');
    expect(fast.at(-1)?.text).toContain('say "好的，我来帮你操作。"');
    expect(fast.at(-1)?.text).toContain('原始输出');

    // A structured payload without a speech field becomes a neutral spoken fallback, never an action.
    scripted([{ mode: 'fast', content: '{"verb":"click","x":100,"y":200}\n' }]);
    await s.runtime.submit('帮我操作一下');
    expect(s.execute).not.toHaveBeenCalled();
    expect(s.report.mock.calls.filter(([update]) => update.assistant === '我这边回复格式出了点问题，请再说一次。')).toHaveLength(1);
    expect(s.report.mock.calls.some(([update]) => update.phase === 'error')).toBe(false);
    fast = appended.filter((event) => event.kind === 'fast_assistant');
    expect(fast.at(-1)?.text).toContain('原始输出');
    expect(fast.at(-1)?.text).toContain('"verb":"click"');
  });

  it('still reports malformed known commands instead of speaking them', async () => {
    const s = integration();
    scripted([{ mode: 'fast', content: 'click 100\n' }]);
    await s.runtime.submit('点一下');
    expect(s.execute).not.toHaveBeenCalled();
    expect(s.report.mock.calls.some(([update]) => update.phase === 'error' && update.feedback === 'click 参数数量不正确')).toBe(true);
  });

  it('a pure say/done answer skips verification, while noop still goes to the slow brain', async () => {
    const s = integration();
    scripted([{ mode: 'fast', content: 'say "你好"\ndone "answered"\n' }]);
    await s.runtime.submit('你好');
    expect(s.slow).not.toHaveBeenCalled();
    expect(s.report.mock.calls.filter(([update]) => update.assistant === '你好')).toHaveLength(1);
    scripted([{ mode: 'fast', content: 'noop\n' }, { mode: 'reflect', content: complete }]);
    await s.runtime.submit('帮我看看');
    expect(s.slow).toHaveBeenCalledTimes(1);
  });

  it.each(['type "秘密消息"', 'press enter', 'hotkey ctrl+s', 'done "completed"'])('partial speech rejects irreversible or unconfirmed output without reflection: %s', async (line) => {
    const s = integration();
    scripted([{ mode: 'fast', content: `${line}\n` }]);
    expect(await s.runtime.partial('帮我打开微信')).toBe(false);
    expect(s.execute).not.toHaveBeenCalled();
    expect(s.slow).not.toHaveBeenCalled();
    expect(requests()).toHaveLength(1);
    expect(requests()[0]?.automationMode).toBe('fast');
  });

  it('partial speech may prepare a reversible click on a clearly resolved target, but not a destructive one', async () => {
    const s = integration();
    scripted([{ mode: 'fast', content: 'click 500 500\n' }]);
    expect(await s.runtime.partial('帮我打开设置')).toBe(true);
    expect(s.execute).toHaveBeenCalledExactlyOnceWith('tap_screen', '{"x":0.5,"y":0.5}', expect.any(AbortSignal));
    expect(s.slow).not.toHaveBeenCalled();
    expect(await s.runtime.partial('帮我打开设置，然后删除文件')).toBe(false);
  });

  it('partial reversible app preparation runs once, captures a newer frame, and does not enter reflection', async () => {
    const s = integration();
    scripted([{ mode: 'fast', content: 'open_app "WeChat"\n' }]);
    expect(await s.runtime.partial('帮我打开微信，然后')).toBe(true);
    expect(s.execute).toHaveBeenCalledWith('open_app', '{"app":"WeChat"}', expect.any(AbortSignal));
    expect(s.capture).toHaveBeenCalledTimes(2);
    expect(s.capture.mock.calls[1]?.[1]).toBeDefined();
    expect(s.slow).not.toHaveBeenCalled();
  });

  it('watch noop and ignored partial probes do not pollute the committed memory prefix', async () => {
    const s = integration();
    scripted([
      { mode: 'fast', content: 'say "开始关注下载进度"\ndone "watching"\n' },
      { mode: 'fast', content: 'noop\n' },
      { mode: 'fast', content: 'noop\n' },
      { mode: 'fast', content: 'type "禁止"\n' },
      { mode: 'fast', content: 'done "ready"\n' },
    ]);
    await s.runtime.submit('监控下载完成后提醒我');
    expect(await s.runtime.observe(frame(50), 0.2)).toBe(false);
    expect(await s.runtime.observe(frame(51), 0.3)).toBe(false);
    expect(await s.runtime.partial('帮我打开微信')).toBe(false);
    const firstWatch = requests()[1]!.messages;
    const secondWatch = requests()[2]!.messages;
    const ignoredPartial = requests()[3]!.messages;
    expect(secondWatch.slice(0, -1)).toEqual(firstWatch.slice(0, -1));
    expect(ignoredPartial.slice(0, -1)).toEqual(firstWatch.slice(0, -1));
    await s.runtime.submit('新的完整目标');
    expect(requests()[4]!.messages.slice(0, firstWatch.length - 1)).toEqual(firstWatch.slice(0, -1));
    expect(s.slow).not.toHaveBeenCalled();
  });

  it('pausing a pending fast request prevents late model output from causing device input or reflection', async () => {
    const response = deferred<AiChatEventPayload>();
    const s = integration();
    scripted([{ mode: 'fast', content: '', pending: response.promise }]);
    const work = s.runtime.submit('打开设置');
    await vi.waitFor(() => expect(mocks.chat).toHaveBeenCalledTimes(1));
    s.runtime.pause();
    response.resolve(payload('click 100 200\n'));
    await work;
    expect(s.execute).not.toHaveBeenCalled();
    expect(s.slow).not.toHaveBeenCalled();
    expect(s.report).toHaveBeenCalledWith({ phase: 'paused', activity: null, feedback: '已暂停' });
  });

  it('replacing a goal drains the previous gesture and does not append a late old result after the new user goal', async () => {
    const gesture = deferred<{ content: string; after: AutomationFrame }>();
    const oldExecute = vi.fn<HttpAutomationDependencies['execute']>(() => gesture.promise);
    const s = integration({ execute: oldExecute });
    scripted([
      { mode: 'fast', content: 'click 100 200\n', chunks: ['click 100 200\n'] },
      { mode: 'fast', content: 'noop\n' },
      { mode: 'reflect', content: complete },
    ]);
    const old = s.runtime.submit('旧目标');
    await vi.waitFor(() => expect(oldExecute).toHaveBeenCalledTimes(1));
    const next = s.runtime.submit('新目标');
    expect(requests()).toHaveLength(1);
    gesture.resolve({ content: '{"status":"ok","result":"OLD_GESTURE_RESULT"}', after: frame(1) });
    await Promise.all([old, next]);
    const review = s.slow.mock.calls[0]?.[0] as ReviewInput;
    const lastUser = review.timeline.findLastIndex((entry) => entry.kind === 'user');
    expect(review.timeline[lastUser]?.text).toBe('新目标');
    expect(review.timeline.slice(lastUser + 1).some((entry) => entry.text.includes('OLD_GESTURE_RESULT'))).toBe(false);
    expect(s.report.mock.calls.some(([update]) => update.assistant === '旧目标')).toBe(false);
  });

  it('repeated action signatures trigger reflection before the twelve-step burst limit', async () => {
    const s = integration();
    scripted([
      { mode: 'fast', content: 'click 100 200\n' },
      { mode: 'fast', content: 'click 100 200\n' },
      { mode: 'reflect', content: complete },
    ]);
    await s.runtime.submit('打开设置');
    expect(s.execute).toHaveBeenCalledTimes(2);
    expect(requests().map((request) => request.automationMode)).toEqual(['fast', 'fast', 'reflect']);
    expect(s.slow.mock.calls[0]?.[0].note).toContain('1 步循环');
  });

  it('twelve distinct GUI steps hit the fast burst boundary before reflection', async () => {
    const s = integration();
    scripted([
      ...Array.from({ length: 12 }, (_, index): Script => ({ mode: 'fast', content: `click ${100 + index * 20} 200\n` })),
      { mode: 'reflect', content: continueWith('核对最后一步，然后结束') },
      { mode: 'fast', content: 'done "ready"\n' },
      { mode: 'reflect', content: complete },
    ]);
    await s.runtime.submit('完成十二个不同界面步骤');
    expect(requests().slice(0, 12).every((request) => request.automationMode === 'fast')).toBe(true);
    expect(requests()[12]?.automationMode).toBe('reflect');
    expect(s.slow.mock.calls[0]?.[0].step).toBe(12);
    expect(s.execute).toHaveBeenCalledTimes(12);
    expect(s.capture.mock.calls.filter(([, after]) => after !== undefined)).toHaveLength(12);
  });

  it('empty reflection uses a bounded no-thinking rescue with the identical memory prefix', async () => {
    const s = integration();
    scripted([
      { mode: 'fast', content: 'click 100 200\n' },
      { mode: 'fast', content: 'done "review"\n' },
      { mode: 'reflect', content: '' },
      { mode: 'rescue', content: complete },
    ]);
    await s.runtime.submit('确认当前状态');
    expect(requests().map((request) => request.automationMode)).toEqual(['fast', 'fast', 'reflect', 'rescue']);
    expect(requests()[2]?.maxTokens).toBe(6144);
    expect(requests()[3]).toMatchObject({ maxTokens: 512, reasoningEffort: 'off' });
    expect(requests()[3]?.messages).toEqual(requests()[2]?.messages);
    expect(s.report).toHaveBeenCalledWith({ phase: 'listening', activity: null, feedback: '已完成' });
  });

  it('an empty rescue also fails visibly rather than inventing completion', async () => {
    const s = integration();
    scripted([
      { mode: 'fast', content: 'click 100 200\n' },
      { mode: 'fast', content: 'done "review"\n' },
      { mode: 'reflect', content: '' },
      { mode: 'rescue', content: '' },
    ]);
    await s.runtime.submit('核对设置');
    expect(requests().map((request) => request.automationMode)).toEqual(['fast', 'fast', 'reflect', 'rescue']);
    expect(s.report.mock.calls.some(([update]) => update.phase === 'error')).toBe(true);
    expect(s.report.mock.calls.some(([update]) => update.feedback === '已完成')).toBe(false);
  });

  it('accepts array-wrapped, extra-field, fenced/timestamped and null-plan reflections', async () => {
    const s = integration();
    scripted([
      { mode: 'fast', content: 'click 100 200\n' },
      { mode: 'fast', content: 'done "review"\n' },
      { mode: 'reflect', content: '[2026-12-27T17:09:30.179Z] ```json\n[{"task_completed":false,"should_continue":true,"next_action_plan":"核对页面是否滚动","reason":"x"}]\n```\n' },
      { mode: 'fast', content: 'done "ready"\n' },
      { mode: 'reflect', content: '[{"task_completed":true,"should_continue":false,"next_action_plan":null,"extra":1}]' },
    ]);
    await s.runtime.submit('确认设置');
    expect(s.report.mock.calls.some(([update]) => update.phase === 'error')).toBe(false);
    expect(s.report.mock.calls.some(([update]) => update.feedback === '已完成')).toBe(true);
    expect(s.execute).toHaveBeenCalledTimes(1);
  });

  it('repeated scroll cycle reaches a tolerant reflection and continues with the slow plan', async () => {
    const s = integration();
    scripted([
      { mode: 'fast', content: 'scroll 500 400 0 -500\n' },
      { mode: 'fast', content: 'scroll 500 400 0 -500\n' },
      { mode: 'reflect', content: '[{"task_completed":false,"should_continue":true,"next_action_plan":"尝试向下滚动","reason":"页面上方没有变化"}]' },
      { mode: 'fast', content: 'scroll 500 400 0 500\n' },
      { mode: 'fast', content: 'done "已完成滚动"\n' },
      { mode: 'reflect', content: '[{"task_completed":true,"should_continue":false,"next_action_plan":null}]' },
    ]);
    await s.runtime.submit('帮我向上滑动屏幕');
    expect(s.report.mock.calls.some(([update]) => update.phase === 'error')).toBe(false);
    expect(s.report.mock.calls.some(([update]) => update.feedback === '已完成')).toBe(true);
    expect(s.execute).toHaveBeenCalledTimes(3);
    expect(s.slow).toHaveBeenCalledTimes(2);
  });

  it('uses plain-text slow guidance as the next plan instead of failing as a non-object review', async () => {
    const s = integration();
    scripted([
      { mode: 'fast', content: 'click 100 200\n' },
      { mode: 'fast', content: 'done "review"\n' },
      { mode: 'reflect', content: '当前页面没有变化，改为尝试滚动页面。' },
      { mode: 'fast', content: 'done "ready"\n' },
      { mode: 'reflect', content: complete },
    ]);
    await s.runtime.submit('确认设置');
    expect(s.report.mock.calls.some(([update]) => update.phase === 'error')).toBe(false);
    expect(s.report.mock.calls.some(([update]) => update.feedback === '已完成')).toBe(true);
    expect(serialized(requests()[3]!.messages)).toContain('后续计划：当前页面没有变化，改为尝试滚动页面。');
  });

  it('parses timestamp-prefixed fast lines and neutralizes timestamped JSON without erroring', async () => {
    const s = integration();
    scripted([{ mode: 'fast', content: '[2026-12-27T17:09:30.179Z] say "我看到了"\n' }]);
    await s.runtime.submit('看看屏幕');
    expect(s.report.mock.calls.filter(([update]) => update.assistant === '我看到了')).toHaveLength(1);
    expect(s.report.mock.calls.some(([update]) => update.phase === 'error')).toBe(false);

    scripted([{ mode: 'fast', content: '[2026-12-27T17:09:31.000Z] [{"task_completed":false,"should_continue":true,"next_action_plan":"x"}]\n' }]);
    await s.runtime.submit('再做一次');
    expect(s.report.mock.calls.filter(([update]) => update.assistant === '我这边回复格式出了点问题，请再说一次。')).toHaveLength(1);
    expect(s.report.mock.calls.some(([update]) => update.phase === 'error')).toBe(false);
  });

  it.each([
    { task_completed: true, should_continue: true, next_action_plan: 'click 100 200' },
    { task_completed: false, should_continue: true },
    { task_completed: 'true', should_continue: false, next_action_plan: '' },
  ])('reflection rejects contradictory or non-contract values: %j', async (invalid) => {
    const s = integration();
    scripted([{ mode: 'fast', content: 'click 100 200\n' }, { mode: 'fast', content: 'done "review"\n' }, { mode: 'reflect', content: JSON.stringify(invalid) }]);
    await s.runtime.submit('确认设置');
    expect(s.report.mock.calls.some(([update]) => update.phase === 'error')).toBe(true);
    expect(s.report.mock.calls.some(([update]) => update.feedback === '已完成')).toBe(false);
    expect(s.execute).toHaveBeenCalledTimes(1);
  });

  it('a slow plan requesting local command execution pauses instead of invoking a device or script tool', async () => {
    const s = integration();
    scripted([{ mode: 'fast', content: 'escalate "需要查看文件"\n' }, { mode: 'reflect', content: continueWith('run_bash inspect something') }]);
    await s.runtime.submit('分析当前画面');
    expect(s.execute).not.toHaveBeenCalled();
    expect(s.report).toHaveBeenCalledWith({ phase: 'paused', activity: null, feedback: '需要用户处理本机命令' });
  });

  it('records fast, action and reflection events on disk and uses persisted frames when the slow brain recalls history', async () => {
    const appended: AutomationHistoryEventInput[] = [];
    const append = vi.fn((event: AutomationHistoryEventInput) => { appended.push(event); });
    const recall = vi.fn(() => Promise.resolve({
      frames: [{ dataUrl: 'data:image/jpeg;base64,HISTORY-FRAME', index: 7, ts: 70 }],
      text: '历史证据：已打开设置',
    }));
    const history: HistoryRecorder = { append, recall, flush: () => Promise.resolve(), close: () => Promise.resolve() };
    const s = integration({ history }, { history });
    scripted([
      { mode: 'fast', content: 'click 100 200\n' },
      { mode: 'fast', content: 'done "looks good"\n' },
      { mode: 'reflect', content: continueWith('recall_history last 5m') },
      { mode: 'reflect', content: complete },
    ]);
    await s.runtime.submit('打开设置');
    expect(s.slow).toHaveBeenCalledTimes(1);
    expect(recall).toHaveBeenCalledExactlyOnceWith('recall_history last 5m');
    expect(requests().map((request) => request.automationMode)).toEqual(['fast', 'fast', 'reflect', 'reflect']);
    expect(serialized(requests()[3]!.messages)).toContain('历史证据：已打开设置');
    expect(serialized(requests()[3]!.messages)).toContain('data:image/jpeg;base64,HISTORY-FRAME');
    const kinds = appended.map((event) => event.kind);
    for (const kind of ['fast_user', 'fast_assistant', 'action', 'action_result', 'reflect_user', 'reflect_assistant']) {
      expect(kinds).toContain(kind);
    }
    const actionResult = appended.find((event) => event.kind === 'action_result');
    expect(actionResult?.frames?.[0]?.index).toBeGreaterThan(0);
    expect(appended.some((event) => event.frames?.some((item) => item.dataUrl.includes('HISTORY-FRAME')))).toBe(true);
  });

  it('falls back to the resident memory recall when the persistent history cannot be read', async () => {
    const recall = vi.fn(() => Promise.reject(new Error('历史目录不可用')));
    const history: HistoryRecorder = {
      append: vi.fn(), recall, flush: () => Promise.resolve(), close: () => Promise.resolve(),
    };
    const s = integration({ history }, { history });
    scripted([
      { mode: 'fast', content: 'click 100 200\n' },
      { mode: 'fast', content: 'done "ok"\n' },
      { mode: 'reflect', content: continueWith('recall_history last 5m') },
      { mode: 'reflect', content: complete },
    ]);
    await s.runtime.submit('打开设置');
    expect(recall).toHaveBeenCalledTimes(1);
    expect(s.execute).toHaveBeenCalledTimes(1);
    expect(serialized(requests()[3]!.messages)).toContain('以下仅为本次会话的历史证据');
    expect(s.report).toHaveBeenCalledWith({ phase: 'listening', activity: null, feedback: '已完成' });
  });

  it('warm-prefills the compacted prefix in the background without blocking or changing the active goal', async () => {
    const s = integration({}, { contextTokens: 13000, prefill: true });
    scripted([
      { mode: 'fast', content: 'say "一"\ndone "a"\n' },
      { mode: 'fast', content: 'say "二"\ndone "b"\n' },
      { mode: 'fast', content: 'say "三"\ndone "c"\n' },
      { mode: 'fast', content: 'say "四"\ndone "d"\n' },
      { mode: 'fast', content: 'say "五"\ndone "e"\n' },
      { mode: 'prefill', content: '' },
    ]);
    for (const goal of ['第一轮', '第二轮', '第三轮', '第四轮', '第五轮']) await s.runtime.submit(goal);
    await vi.waitFor(() => {
      const modes = requests().map((request) => request.automationMode);
      expect(modes.filter((mode) => mode === 'fast')).toHaveLength(5);
      expect(modes.filter((mode) => mode === 'prefill')).toHaveLength(1);
    });
    expect(s.report.mock.calls.some(([update]) => update.phase === 'error')).toBe(false);
    const prefill = requests().find((request) => request.automationMode === 'prefill')!;
    expect(prefill.maxTokens).toBeUndefined();
    expect(prefill.tools).toBeUndefined();
    expect(serialized(prefill.messages)).toContain('第五轮');
    expect(s.slow).not.toHaveBeenCalled();
  });
});

describe('HTTP overlay ink streaming', () => {
  it('streams multiple overlay commands before say+done without any device action or slow review', async () => {
    const ink = vi.fn();
    const s = integration({ ink });
    scripted([{ mode: 'fast', content: 'pen 100 100 300 300 color=red\ncircle 500 500 120 color=amber\nlabel 500 700 "手机在这里" color=amber\nsay "画好了"\ndone "已标注"\n' }]);
    await s.runtime.submit('帮我标出手机在哪里');
    expect(ink.mock.calls.map(([instruction]) => (instruction as { shape: string }).shape)).toEqual(['pen', 'circle', 'label']);
    expect(ink.mock.calls[2]?.[0]).toMatchObject({ shape: 'label', text: '手机在这里', x: 0.5, y: 0.7 });
    expect(s.execute).not.toHaveBeenCalled();
    expect(s.slow).not.toHaveBeenCalled();
    expect(s.report).toHaveBeenCalledWith({ assistant: '画好了' });
    expect(s.report).toHaveBeenCalledWith({ phase: 'listening', activity: null, feedback: '已完成' });
  });

  it('treats an ink-only fast response as a completed drawing turn', async () => {
    const ink = vi.fn();
    const s = integration({ ink });
    scripted([{ mode: 'fast', content: 'marker 100 500 900 500 color=amber\n' }]);
    await s.runtime.submit('把这一行高亮一下');
    expect(ink).toHaveBeenCalledWith(expect.objectContaining({ shape: 'marker', color: 'amber' }));
    expect(s.execute).not.toHaveBeenCalled();
    expect(s.slow).not.toHaveBeenCalled();
    expect(s.report).toHaveBeenCalledWith({ phase: 'listening', activity: null, feedback: '已完成' });
  });
});
