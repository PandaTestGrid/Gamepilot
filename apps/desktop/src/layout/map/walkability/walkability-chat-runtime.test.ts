import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { aiChat, aiChatCancel, onEngineNotification, type EngineNotification } from '@/lib/rpc';
import { useAiModelsStore } from '@/stores/aiModels.store';
import type { ChatMessage } from '@/stores/chat.store';
import { runWalkabilityChat, type WalkabilityChatOptions } from './walkability-chat-runtime';

vi.mock('@/lib/rpc', () => ({ aiChat: vi.fn(), aiChatCancel: vi.fn(), onEngineNotification: vi.fn() }));
const image = 'data:image/png;base64,YQ==';
const config = { medianRadius: 1, openRadius: 0, closeRadius: 0, minWalkableArea: 0, minBlockedArea: 0, fillHoleArea: 0, erodeRadius: 0 };
const tool = (id = 'tool1', args: unknown = config, name = 'process_walkability') => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
let notify: (event: EngineNotification) => void;
let unsubscribe: ReturnType<typeof vi.fn<() => void>>;
let messages: ChatMessage[];
let controller: AbortController;
let options: WalkabilityChatOptions;
function event(kind: string, extra: Record<string, unknown> = {}, turn = vi.mocked(aiChat).mock.calls.length - 1): void {
  notify({ method: 'ai.chat.event', params: { requestId: vi.mocked(aiChat).mock.calls[turn]![0].requestId, kind, ...extra } });
}
async function start(overrides: Partial<WalkabilityChatOptions> = {}) {
  const promise = runWalkabilityChat({ ...options, ...overrides });
  await vi.waitFor(() => expect(aiChat).toHaveBeenCalled());
  return { promise };
}
beforeEach(() => {
  vi.clearAllMocks();
  unsubscribe = vi.fn();
  messages = [];
  controller = new AbortController();
  options = {
    text: '清理噪点，保留窄路', image, history: [], signal: controller.signal,
    onMessage: message => { messages.push(message); },
    onPatch: (id, patch) => { messages = messages.map(message => message.id === id ? { ...message, ...patch } : message); },
    execute: vi.fn().mockResolvedValue({ content: '已处理 12 个像素', image }), onReasoning: vi.fn(),
  };
  useAiModelsStore.setState({ models: [{ id: 'v', label: 'Vision', model: 'vision', baseUrl: 'https://model.test/v1', apiKey: 'secret-key' }], activeId: 'v' });
  vi.mocked(aiChat).mockResolvedValue({ requestId: 'ack' });
  vi.mocked(aiChatCancel).mockResolvedValue({ cancelled: true });
  vi.mocked(onEngineNotification).mockImplementation(handler => { notify = handler; return Promise.resolve(unsubscribe); });
  vi.stubGlobal('Image', class {
    naturalWidth = 1600;
    naturalHeight = 800;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    set src(value: string) { if (value) queueMicrotask(() => this.onload?.()); }
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('walkability conversation runtime', () => {
  it('streams natural text and reasoning, handles final snapshots, and cleans its listener', async () => {
    const { promise } = await start();
    expect(vi.mocked(onEngineNotification)).toHaveBeenCalledBefore(vi.mocked(aiChat));
    const request = vi.mocked(aiChat).mock.calls[0]![0];
    expect(request).toMatchObject({ toolChoice: 'auto', model: 'vision' });
    expect(request.tools).toHaveLength(1);
    expect(request.tools![0]).toMatchObject({ function: { name: 'process_walkability', strict: true, parameters: { additionalProperties: false, required: Object.keys(config) } } });
    expect(request.messages.at(-1)).toMatchObject({ role: 'user', content: [{ type: 'text', text: options.text }, { type: 'image_url', image_url: { url: image } }] });
    event('delta', { content: '建议', reasoning: '先观察' });
    expect(messages.at(-1)).toMatchObject({ text: '建议', reasoning: '先观察', streaming: true });
    event('delta', { content: '保留窄路。', reasoning: '再比较' });
    event('done', { finishReason: 'stop' });
    await promise;
    expect(messages.at(-1)).toMatchObject({ role: 'assistant', text: '建议保留窄路。', reasoning: '先观察再比较', streaming: false, error: null });
    expect(options.onReasoning).toHaveBeenLastCalledWith('先观察再比较');
    expect(options.execute).not.toHaveBeenCalled();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });
  it('executes validated tools and sends all tool results before feedback and followup using the model snapshot', async () => {
    const { promise } = await start();
    useAiModelsStore.setState({ models: [], activeId: null });
    event('done', { content: '我来清理。', toolCalls: [tool('a'), tool('b')], finishReason: 'tool_calls' });
    await vi.waitFor(() => expect(aiChat).toHaveBeenCalledTimes(2));
    expect(options.execute).toHaveBeenCalledTimes(2);
    expect(options.execute).toHaveBeenCalledWith(config);
    const followup = vi.mocked(aiChat).mock.calls[1]![0];
    expect(followup.model).toBe('vision');
    expect(followup.messages.slice(-5).map(message => message.role)).toEqual(['assistant', 'tool', 'tool', 'user', 'user']);
    expect(followup.messages.slice(-4, -2)).toMatchObject([{ tool_call_id: 'a', content: '已处理 12 个像素' }, { tool_call_id: 'b' }]);
    expect(messages.filter(message => message.role === 'tool')).toHaveLength(2);
    expect(messages.filter(message => message.role === 'tool').every(message => message.tool?.status === 'done' && message.tool.image === image)).toBe(true);
    event('done', { content: '已清理噪点，窄路保留。' });
    await promise;
    expect(messages.at(-1)?.text).toBe('已清理噪点，窄路保留。');
  });
  it.each([{ medianRadius: 1 }, { ...config, medianRadius: 4 }, { ...config, extra: 'script' }])('rejects invalid arguments without execution and gives the model an actual error result', async args => {
    const { promise } = await start();
    event('done', { toolCalls: [tool('a', args)] });
    await vi.waitFor(() => expect(aiChat).toHaveBeenCalledTimes(2));
    expect(options.execute).not.toHaveBeenCalled();
    expect(messages.find(message => message.role === 'tool')).toMatchObject({ streaming: false, tool: { status: 'error' } });
    event('done', { content: '参数无效，未执行修改。' });
    await promise;
  });
  it('does not execute device/unknown tools', async () => {
    const { promise } = await start();
    event('done', { toolCalls: [tool('a', config, 'device_click')] });
    await vi.waitFor(() => expect(aiChat).toHaveBeenCalledTimes(2));
    expect(options.execute).not.toHaveBeenCalled();
    event('done', { content: '不能控制设备。' });
    await promise;
  });
  it('aborts before execution even if a valid done event arrived first; cancels again after late ACK', async () => {
    let ack!: (value: { requestId: string }) => void;
    vi.mocked(aiChat).mockReturnValue(new Promise(resolve => { ack = resolve; }));
    const { promise } = await start();
    event('done', { toolCalls: [tool()] });
    controller.abort();
    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
    expect(options.execute).not.toHaveBeenCalled();
    expect(aiChatCancel).toHaveBeenCalledOnce();
    ack({ requestId: 'ack' });
    await vi.waitFor(() => expect(aiChatCancel).toHaveBeenCalledTimes(2));
    expect(unsubscribe).toHaveBeenCalledOnce();
  });
  it('cleans up a late subscription after abort without sending', async () => {
    let subscribe!: (stop: () => void) => void;
    vi.mocked(onEngineNotification).mockReturnValue(new Promise(resolve => { subscribe = resolve; }));
    const promise = runWalkabilityChat(options);
    await vi.waitFor(() => expect(onEngineNotification).toHaveBeenCalled());
    controller.abort();
    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
    subscribe(unsubscribe);
    await vi.waitFor(() => expect(unsubscribe).toHaveBeenCalledOnce());
    expect(aiChat).not.toHaveBeenCalled();
  });
  it('sanitizes provider failures and enforces response bounds', async () => {
    const first = await start();
    event('error', { error: 'secret-key https://private.test data:image/png;base64,private' });
    await expect(first.promise).rejects.toThrow('AI 请求失败');
    expect(JSON.stringify(messages)).not.toContain('secret-key');
    vi.mocked(aiChat).mockClear();
    const second = await start();
    event('delta', { reasoning: 'a'.repeat(64_001) });
    await expect(second.promise).rejects.toThrow('回复过长');
  });
  it('limits parallel tool calls to four before executing any', async () => {
    const { promise } = await start();
    event('done', { toolCalls: Array.from({ length: 5 }, (_, i) => tool(String(i))) });
    await expect(promise).rejects.toThrow('次数上限');
    expect(options.execute).not.toHaveBeenCalled();
  });
  it('stops during execution without feeding late results or starting another turn', async () => {
    let finish!: (value: { content: string }) => void;
    const execute = vi.fn().mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const { promise } = await start({ execute });
    event('done', { toolCalls: [tool()] });
    await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce());
    controller.abort();
    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
    finish({ content: 'late mutation result' });
    await Promise.resolve();
    expect(aiChat).toHaveBeenCalledOnce();
    expect(messages.find(message => message.role === 'tool')?.tool?.status).toBe('error');
  });
  it('bounds history to 20 text-only user/assistant entries', async () => {
    const history: ChatMessage[] = Array.from({ length: 30 }, (_, id) => ({ id, role: 'user', text: String(id), reasoning: 'private', error: null, streaming: false }));
    history.push({ ...history[0]!, role: 'tool', text: 'tool private' });
    const { promise } = await start({ history });
    const request = vi.mocked(aiChat).mock.calls[0]![0];
    expect(request.messages).toHaveLength(22);
    expect(request.messages[1]).toEqual({ role: 'user', content: '10' });
    event('done', { content: '可以。' });
    await promise;
  });
  it('bounds the whole operation including execution to 120 seconds', async () => {
    vi.useFakeTimers();
    const promise = runWalkabilityChat(options);
    const rejection = expect(promise).rejects.toThrow('超时');
    await vi.advanceTimersByTimeAsync(120_000);
    await rejection;
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(aiChatCancel).toHaveBeenCalled();
  });
  it('validates data URL and actual decoded dimensions before any request', async () => {
    await expect(runWalkabilityChat({ ...options, image: 'https://private.test/image' })).rejects.toThrow('区域图片');
    vi.stubGlobal('Image', class {
      naturalWidth = 1601; naturalHeight = 800;
      onload: (() => void) | null = null; onerror: (() => void) | null = null;
      set src(value: string) { if (value) queueMicrotask(() => this.onload?.()); }
    });
    await expect(runWalkabilityChat(options)).rejects.toThrow('尺寸');
    expect(aiChat).not.toHaveBeenCalled();
  });
});
