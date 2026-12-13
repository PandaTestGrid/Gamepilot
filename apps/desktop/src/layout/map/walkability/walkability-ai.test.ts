import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { aiChat, aiChatCancel, onEngineNotification, type EngineNotification } from '@/lib/rpc';
import { useAiModelsStore } from '@/stores/aiModels.store';
import { requestWalkabilityAi } from './walkability-ai';
import { parseWalkabilityProposals, WALKABILITY_AI_MAX_RESPONSE } from './walkability-ai-proposals';

vi.mock('@/lib/rpc', () => ({ aiChat: vi.fn(), aiChatCancel: vi.fn(), onEngineNotification: vi.fn() }));
const valid = JSON.stringify({ polygons: [{ state: 'walkable', points: [[0, 0], [100, 0], [100, 50]] }] });
const params = { image: 'data:image/png;base64,YQ==', width: 100, height: 50, instruction: '标出道路', consent: true };
let notify: (event: EngineNotification) => void;
let unsubscribe: ReturnType<typeof vi.fn<() => void>>;
function event(kind: string, extra: Record<string, unknown> = {}, requestId?: string): void {
  notify({ method: 'ai.chat.event', params: { requestId: requestId ?? vi.mocked(aiChat).mock.calls[0]![0].requestId, kind, ...extra } });
}
async function start(overrides: Partial<typeof params> & { signal?: AbortSignal; timeoutMs?: number } = {}) {
  const promise = requestWalkabilityAi({ ...params, ...overrides });
  await vi.waitFor(() => expect(aiChat).toHaveBeenCalled());
  return { promise };
}

beforeEach(() => {
  vi.clearAllMocks();
  unsubscribe = vi.fn();
  useAiModelsStore.setState({ models: [{ id: 'v', label: 'Vision', model: 'vision', baseUrl: 'https://model.test/v1', apiKey: 'secret-key' }], activeId: 'v' });
  vi.mocked(aiChat).mockResolvedValue({ requestId: 'ack' });
  vi.mocked(aiChatCancel).mockResolvedValue({ cancelled: true });
  vi.mocked(onEngineNotification).mockImplementation((handler) => { notify = handler; return Promise.resolve(unsubscribe); });
  vi.stubGlobal('Image', class {
    naturalWidth = 100;
    naturalHeight = 50;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    set src(value: string) { if (value) queueMicrotask(() => this.onload?.()); }
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('walkability proposals', () => {
  it('uses absolute image pixels and preserves unknown', () => {
    expect(parseWalkabilityProposals(valid.replace('walkable', 'unknown'), 100, 50)[0]).toEqual({ state: 'unknown', points: [[0, 0], [100, 0], [100, 50]] });
  });
  it.each([
    'not JSON', '{"polygons":[],"extra":true}',
    valid.replace('100,50', '101,50'), valid.replace('100,50', '100,-1'),
    valid.replace('100,50', 'null,50'), valid.replace('100,50', '1e309,50'),
    valid.replace('walkable', 'safe'), valid.replace('100,50', '100,0'),
    JSON.stringify({ polygons: Array.from({ length: 65 }, () => ({ state: 'unknown', points: [[0, 0], [1, 0], [1, 1]] })) }),
    JSON.stringify({ polygons: [{ state: 'unknown', points: Array.from({ length: 129 }, () => [0, 0]) }] }),
    ' '.repeat(WALKABILITY_AI_MAX_RESPONSE + 1),
  ])('rejects malformed/unbounded output (%#)', (text) => {
    expect(() => parseWalkabilityProposals(text, 100, 50)).toThrow();
  });
});

describe('review-only transport', () => {
  it('subscribes before send, disables tools, accepts streamed deltas and ignores unrelated requests', async () => {
    const { promise } = await start();
    expect(vi.mocked(onEngineNotification)).toHaveBeenCalledBefore(vi.mocked(aiChat));
    expect(vi.mocked(aiChat).mock.calls[0]![0]).toMatchObject({ tools: [], toolChoice: 'none', model: 'vision' });
    event('done', { content: 'invalid' }, 'unrelated');
    event('delta', { content: valid.slice(0, 20) });
    event('delta', { content: valid.slice(20) });
    event('done', { finishReason: 'stop' });
    await expect(promise).resolves.toEqual(parseWalkabilityProposals(valid, 100, 50));
    expect(unsubscribe).toHaveBeenCalledOnce();
  });
  it('done content replaces deltas', async () => {
    const { promise } = await start();
    event('delta', { content: 'partial' });
    event('done', { content: valid });
    await expect(promise).resolves.toHaveLength(1);
  });
  it('requires consent, bounded size, matching actual dimensions, and image data URLs before transport', async () => {
    await expect(requestWalkabilityAi({ ...params, consent: false })).rejects.toThrow('同意');
    await expect(requestWalkabilityAi({ ...params, width: 1601 })).rejects.toThrow('1600');
    await expect(requestWalkabilityAi({ ...params, width: 99 })).rejects.toThrow('实际尺寸');
    await expect(requestWalkabilityAi({ ...params, image: 'https://image.test' })).rejects.toThrow('区域图片');
    expect(aiChat).not.toHaveBeenCalled();
  });
  it('cancels promptly and ignores late notifications; repeats cancel after late ACK', async () => {
    let acknowledge!: (value: { requestId: string }) => void;
    vi.mocked(aiChat).mockReturnValue(new Promise((resolve) => { acknowledge = resolve; }));
    const abort = new AbortController();
    const { promise } = await start({ signal: abort.signal });
    abort.abort();
    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
    event('done', { content: valid });
    expect(aiChatCancel).toHaveBeenCalledOnce();
    acknowledge({ requestId: 'ack' });
    await vi.waitFor(() => expect(aiChatCancel).toHaveBeenCalledTimes(2));
    expect(unsubscribe).toHaveBeenCalledOnce();
  });
  it('cleans up a late subscription without sending after cancellation', async () => {
    let subscribe!: (stop: () => void) => void;
    vi.mocked(onEngineNotification).mockReturnValue(new Promise((resolve) => { subscribe = resolve; }));
    const abort = new AbortController();
    const promise = requestWalkabilityAi({ ...params, signal: abort.signal });
    await vi.waitFor(() => expect(onEngineNotification).toHaveBeenCalled());
    abort.abort();
    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
    subscribe(unsubscribe);
    await vi.waitFor(() => expect(unsubscribe).toHaveBeenCalledOnce());
    expect(aiChat).not.toHaveBeenCalled();
  });
  it('times out and cancels', async () => {
    const { promise } = await start({ timeoutMs: 1000 });
    const rejection = expect(promise).rejects.toThrow('超时');
    await rejection;
    expect(aiChatCancel).toHaveBeenCalledOnce();
  });
  it.each([
    { kind: 'done', content: 'This model cannot process images.' },
    { kind: 'done', content: valid, finishReason: 'length' },
    { kind: 'done', content: valid, toolCalls: [{}] },
    { kind: 'delta', content: 'x'.repeat(WALKABILITY_AI_MAX_RESPONSE + 1) },
    { kind: 'error', error: 'secret-key data:image/png;base64,private' },
  ])('rejects unsafe or text-only results without leaking provider details (%#)', async ({ kind, ...extra }) => {
    const { promise } = await start();
    event(kind, extra);
    const error = await promise.catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).not.toContain('secret-key');
    expect((error as Error).message).not.toContain('data:image');
  });
});
