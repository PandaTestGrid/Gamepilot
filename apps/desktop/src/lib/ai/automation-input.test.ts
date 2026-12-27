import { beforeEach, describe, expect, it, vi } from 'vitest';
import { dispatchAutomationInput, startAutomationConversation } from './automation-input';

const mocks = vi.hoisted(() => ({
  enabled: true,
  protocol: 'http',
  httpStart: vi.fn<(...args: boolean[]) => Promise<void>>(),
  httpSubmit: vi.fn<(text: string) => void>(),
  realtimeStart: vi.fn<() => Promise<void>>(),
  realtimeSubmit: vi.fn<(text: string) => void>(),
  toast: vi.fn(),
  agentSend: vi.fn(),
}));
vi.mock('@/stores/dualBrain.store', () => ({ useDualBrainStore: { getState: () => ({ enabled: mocks.enabled }) } }));
vi.mock('@/stores/voiceModel.store', () => ({ useVoiceModelStore: { getState: () => ({ protocol: mocks.protocol }) } }));
vi.mock('@/stores/httpAutomation.store', () => ({
  useHttpAutomationStore: { getState: () => ({ start: mocks.httpStart, submit: mocks.httpSubmit }) },
}));
vi.mock('@/stores/liveVideo.store', () => ({
  useLiveVideoStore: { getState: () => ({ start: mocks.realtimeStart, submitInstruction: mocks.realtimeSubmit }) },
}));
vi.mock('@/stores/toast.store', () => ({ useToastStore: { getState: () => ({ push: mocks.toast }) } }));
vi.mock('@/stores/chat.store', () => ({ useChatStore: { getState: () => ({ send: mocks.agentSend }) } }));

function deferred(): { promise: Promise<void>; resolve: () => void; reject: (error: Error) => void } {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
async function flush(): Promise<void> {
  for (let index = 0; index < 6; index += 1) await Promise.resolve();
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.enabled = true;
  mocks.protocol = 'http';
  mocks.httpStart.mockResolvedValue();
  mocks.realtimeStart.mockResolvedValue();
});

describe('automation input protocol routing', () => {
  it('routes HTTP opt-in goals to pure HTTP automation, never realtime or Agent', async () => {
    expect(dispatchAutomationInput('打开设置')).toBe(true);
    await flush();
    expect(mocks.httpStart).toHaveBeenCalledExactlyOnceWith(false);
    expect(mocks.httpSubmit).toHaveBeenCalledExactlyOnceWith('打开设置');
    expect(mocks.realtimeStart).not.toHaveBeenCalled();
    expect(mocks.realtimeSubmit).not.toHaveBeenCalled();
    expect(mocks.agentSend).not.toHaveBeenCalled();
  });

  it('routes realtime typed goals to the existing live submitInstruction path', async () => {
    mocks.protocol = 'realtime';
    expect(dispatchAutomationInput('打开背包')).toBe(true);
    await flush();
    expect(mocks.realtimeStart).toHaveBeenCalledTimes(1);
    expect(mocks.realtimeSubmit).toHaveBeenCalledExactlyOnceWith('打开背包');
    expect(mocks.httpStart).not.toHaveBeenCalled();
    expect(mocks.httpSubmit).not.toHaveBeenCalled();
    expect(mocks.agentSend).not.toHaveBeenCalled();
  });

  it.each(['http', 'realtime'] as const)('returns false for legacy handling when opt-in is off: %s', async (protocol) => {
    mocks.protocol = protocol;
    mocks.enabled = false;
    expect(dispatchAutomationInput('传统指令')).toBe(false);
    await flush();
    expect(mocks.httpStart).not.toHaveBeenCalled();
    expect(mocks.realtimeStart).not.toHaveBeenCalled();
    expect(mocks.httpSubmit).not.toHaveBeenCalled();
    expect(mocks.realtimeSubmit).not.toHaveBeenCalled();
    expect(mocks.agentSend).not.toHaveBeenCalled();
  });

  it('consumes blank opt-in input without starting either transport', () => {
    expect(dispatchAutomationInput('  \n ')).toBe(true);
    expect(mocks.httpStart).not.toHaveBeenCalled();
    expect(mocks.realtimeStart).not.toHaveBeenCalled();
  });

  it.each(['http', 'realtime'] as const)('keeps only the newest input while startup is pending: %s', async (protocol) => {
    mocks.protocol = protocol;
    const opening = deferred();
    const start = protocol === 'http' ? mocks.httpStart : mocks.realtimeStart;
    start.mockReturnValue(opening.promise);
    expect(dispatchAutomationInput('旧目标')).toBe(true);
    expect(dispatchAutomationInput('中间目标')).toBe(true);
    expect(dispatchAutomationInput('最新目标')).toBe(true);
    opening.resolve();
    await flush();
    const submit = protocol === 'http' ? mocks.httpSubmit : mocks.realtimeSubmit;
    expect(submit).toHaveBeenCalledExactlyOnceWith('最新目标');
  });

  it('drops superseded input even when startup completes out of order', async () => {
    const first = deferred();
    const second = deferred();
    mocks.httpStart.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    dispatchAutomationInput('旧目标');
    dispatchAutomationInput('新目标');
    second.resolve();
    await flush();
    first.resolve();
    await flush();
    expect(mocks.httpSubmit).toHaveBeenCalledExactlyOnceWith('新目标');
  });

  it.each(['disable', 'protocol'] as const)('drops pending input after configuration changes: %s', async (change) => {
    const opening = deferred();
    mocks.httpStart.mockReturnValue(opening.promise);
    dispatchAutomationInput('不可发送');
    if (change === 'disable') mocks.enabled = false;
    else mocks.protocol = 'realtime';
    opening.resolve();
    await flush();
    expect(mocks.httpSubmit).not.toHaveBeenCalled();
    expect(mocks.realtimeSubmit).not.toHaveBeenCalled();
  });

  it.each(['http', 'realtime'] as const)('shows startup failure and does not fall back to Agent: %s', async (protocol) => {
    mocks.protocol = protocol;
    const start = protocol === 'http' ? mocks.httpStart : mocks.realtimeStart;
    start.mockRejectedValue(new Error('启动被拒绝'));
    expect(dispatchAutomationInput('打开设置')).toBe(true);
    await flush();
    expect(mocks.toast).toHaveBeenCalledExactlyOnceWith('启动被拒绝', undefined, 'error');
    expect(mocks.httpSubmit).not.toHaveBeenCalled();
    expect(mocks.realtimeSubmit).not.toHaveBeenCalled();
    expect(mocks.agentSend).not.toHaveBeenCalled();
  });

  it('starts the HTTP conversation microphone only through explicit conversation start', async () => {
    await startAutomationConversation();
    expect(mocks.httpStart).toHaveBeenCalledExactlyOnceWith(true);
    expect(mocks.realtimeStart).not.toHaveBeenCalled();
  });

  it('starts realtime conversation through its existing live transport', async () => {
    mocks.protocol = 'realtime';
    await startAutomationConversation();
    expect(mocks.realtimeStart).toHaveBeenCalledTimes(1);
    expect(mocks.httpStart).not.toHaveBeenCalled();
  });
});
