/** 语音听写：按住说话/连续听写 → 录音 → 识别 → 文字放进输入框；不触发电话或 Agent。 */
import { waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ensureEgressConsent } from '@/lib/ai/egress-consent';
import { aiStt } from '@/lib/rpc';
import { startVoiceRecording } from '@/lib/voice/recorder';
import { speakReply, stopSpeaking } from '@/lib/voice/tts';
import { useAiModelsStore } from '@/stores/aiModels.store';
import { useChatStore } from '@/stores/chat.store';
import { useDualBrainStore } from '@/stores/dualBrain.store';
import { useHttpAutomationStore } from '@/stores/httpAutomation.store';
import { useLiveVideoStore } from '@/stores/liveVideo.store';
import { useToastStore } from '@/stores/toast.store';
import { useVoiceStore } from '@/stores/voice.store';

const { handlers } = vi.hoisted(() => ({
  handlers: [] as Array<(notification: { method: string; params: Record<string, unknown> }) => void>,
}));

vi.mock('@/lib/voice/recorder', () => ({
  startVoiceRecording: vi.fn(),
  voiceCaptureSupported: vi.fn(() => true),
}));
vi.mock('@/lib/voice/tts', () => ({
  speakReply: vi.fn(() => true),
  stopSpeaking: vi.fn(),
  isSpeaking: vi.fn(() => false),
}));
vi.mock('@/lib/ai/egress-consent', () => ({
  ensureEgressConsent: vi.fn(() => Promise.resolve(true)),
}));
vi.mock('@/lib/rpc', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  aiStt: vi.fn(),
  onEngineNotification: vi.fn(
    (handler: (notification: { method: string; params: Record<string, unknown> }) => void) => {
      handlers.push(handler);
      return Promise.resolve(() => undefined);
    },
  ),
}));

const recorder = {
  analyser: null,
  stop: vi.fn(() =>
    Promise.resolve({
      wavBase64: 'AAAA',
      durationMs: 1200,
      hasSpeech: true,
      speechAfterSnapshot: false,
      sampleRate: 16000,
    }),
  ),
  snapshot: vi.fn(() =>
    Promise.resolve({
      wavBase64: 'EARLY',
      durationMs: 800,
      hasSpeech: true,
      speechAfterSnapshot: false,
      sampleRate: 16000,
    }),
  ),
  cancel: vi.fn(),
};

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  useVoiceStore.setState({
    baseUrl: 'https://api.example.test',
    apiKey: 'sk-test',
    model: 'whisper-1',
    protocol: 'openai',
    language: '',
    early: 'auto',
    speakReplies: false,
    recording: false,
    transcribing: false,
    continuous: false,
    analyser: null,
    dictationText: '',
    lastDictation: '',
  });
  useDualBrainStore.setState({ enabled: false });
  useHttpAutomationStore.setState({ active: false, phase: 'listening', activity: null, feedback: null, liveText: '', listening: false, transcript: [] } as never);
  useLiveVideoStore.setState({ active: false, phase: 'idle', activity: null, feedback: null, transcript: [], interrupt: vi.fn(), stop: vi.fn(() => Promise.resolve()) } as never);
  useAiModelsStore.setState({ models: [], activeId: null });
  useChatStore.setState({
    messages: [],
    history: [],
    permission: 'full',
    subtask: null,
    activeRequestId: null,
    streamingId: null,
    busy: false,
  });
  useToastStore.setState({ toasts: [] });
  useVoiceStore.getState().cancelRecording();
  vi.mocked(startVoiceRecording).mockResolvedValue(recorder);
  vi.mocked(aiStt).mockResolvedValue({ text: '打开设置', protocol: 'openai', model: 'whisper-1', ms: 80 });
  vi.mocked(ensureEgressConsent).mockResolvedValue(true);
});

describe('语音输入', () => {
  it('按住：开始录音；松开：识别成文字放进输入框，不自动发送', async () => {
    const unlisten = await useVoiceStore.getState().init();
    const send = vi.spyOn(useChatStore.getState(), 'send').mockImplementation(() => undefined);
    const submitTask = vi.spyOn(useChatStore.getState(), 'submitTask');
    const handler = handlers.at(-1)!;

    handler({ method: 'voice.ptt', params: { state: 'down' } });
    await waitFor(() => expect(useVoiceStore.getState().recording).toBe(true));

    handler({ method: 'voice.ptt', params: { state: 'up' } });
    await waitFor(() => expect(useVoiceStore.getState().dictationText).toBe('打开设置'));
    expect(useVoiceStore.getState().lastDictation).toBe('打开设置');
    expect(send).not.toHaveBeenCalled();
    expect(submitTask).not.toHaveBeenCalled();
    expect(useChatStore.getState().messages).toHaveLength(0);
    expect(ensureEgressConsent).toHaveBeenCalledWith(
      'https://api.example.test',
      'audio',
      'full',
      expect.anything(),
    );
    expect(aiStt).toHaveBeenCalledWith(
      expect.objectContaining({
        baseUrl: 'https://api.example.test',
        model: 'whisper-1',
        protocol: 'openai',
        audioBase64: 'AAAA',
      }),
    );
    await waitFor(() => expect(useVoiceStore.getState().transcribing).toBe(false));
    send.mockRestore();
    unlisten();
  });

  it('录音期间发布同一个 analyser，结束后交给处理波形', async () => {
    const analyser = {} as AnalyserNode;
    vi.mocked(startVoiceRecording).mockResolvedValue({ ...recorder, analyser });
    const unlisten = await useVoiceStore.getState().init();
    const handler = handlers.at(-1)!;

    handler({ method: 'voice.ptt', params: { state: 'down' } });
    await waitFor(() => expect(useVoiceStore.getState().analyser).toBe(analyser));
    handler({ method: 'voice.ptt', params: { state: 'up' } });
    await waitFor(() => expect(useVoiceStore.getState().transcribing).toBe(true));
    expect(useVoiceStore.getState().analyser).toBeNull();
    unlisten();
  });

  it('急停会取消正在进行的录音且不发请求', async () => {
    const unlisten = await useVoiceStore.getState().init();
    const handler = handlers.at(-1)!;
    handler({ method: 'voice.ptt', params: { state: 'down' } });
    await waitFor(() => expect(useVoiceStore.getState().recording).toBe(true));

    handler({ method: 'safety.stop', params: { reason: 'esc2', stopped: {} } });
    handler({ method: 'voice.ptt', params: { state: 'up' } });

    expect(useVoiceStore.getState().recording).toBe(false);
    expect(recorder.cancel).toHaveBeenCalled();
    expect(aiStt).not.toHaveBeenCalled();
    unlisten();
  });

  it('未配置识别模型时提示去设置，不打开麦克风', async () => {
    useVoiceStore.setState({ model: '' });
    const unlisten = await useVoiceStore.getState().init();

    handlers.at(-1)!({ method: 'voice.ptt', params: { state: 'down' } });

    await waitFor(() => expect(useToastStore.getState().toasts.at(-1)?.message).toContain('设置 → 语音'));
    expect(startVoiceRecording).not.toHaveBeenCalled();
    unlisten();
  });

  it('提前识别：停顿先转写，松键没有新语音时复用结果不再请求', async () => {
    useVoiceStore.setState({ early: 'on' });
    let onPause: (() => void) | undefined;
    vi.mocked(startVoiceRecording).mockImplementation((options) => {
      onPause = options?.onPause;
      return Promise.resolve(recorder);
    });
    vi.mocked(aiStt).mockImplementation(({ audioBase64 }) =>
      Promise.resolve({
        text: audioBase64 === 'EARLY' ? '提前结果' : '完整结果',
        protocol: 'openai',
        model: 'whisper-1',
        ms: 80,
      }),
    );
    const unlisten = await useVoiceStore.getState().init();
    const handler = handlers.at(-1)!;

    handler({ method: 'voice.ptt', params: { state: 'down' } });
    await waitFor(() => expect(useVoiceStore.getState().recording).toBe(true));
    expect(onPause).toBeTypeOf('function');
    onPause?.();
    await waitFor(() =>
      expect(vi.mocked(aiStt).mock.calls.some(([params]) => params.audioBase64 === 'EARLY')).toBe(true),
    );

    handler({ method: 'voice.ptt', params: { state: 'up' } });
    await waitFor(() => expect(useVoiceStore.getState().dictationText).toBe('提前结果'));
    expect(useVoiceStore.getState().lastDictation).toBe('提前结果');
    expect(aiStt).toHaveBeenCalledTimes(1);
    unlisten();
  });

  it('全静音录音不调用识别服务', async () => {
    vi.mocked(startVoiceRecording).mockResolvedValue({
      ...recorder,
      stop: vi.fn(() =>
        Promise.resolve({
          wavBase64: '',
          durationMs: 0,
          hasSpeech: false,
          speechAfterSnapshot: false,
          sampleRate: 16000,
        }),
      ),
    });
    const unlisten = await useVoiceStore.getState().init();
    const handler = handlers.at(-1)!;
    handler({ method: 'voice.ptt', params: { state: 'down' } });
    await waitFor(() => expect(useVoiceStore.getState().recording).toBe(true));
    handler({ method: 'voice.ptt', params: { state: 'up' } });

    await waitFor(() => expect(useToastStore.getState().toasts.at(-1)?.message).toBe('没听清，请再说一次'));
    expect(aiStt).not.toHaveBeenCalled();
    unlisten();
  });

  it('开启朗读回复后朗读新的完成回复', async () => {
    useVoiceStore.setState({ speakReplies: true });
    const unlisten = await useVoiceStore.getState().init();

    useChatStore.setState({
      messages: [
        { id: 10, role: 'assistant', text: '完成了', reasoning: '', streaming: false, error: null },
      ],
    });

    expect(speakReply).toHaveBeenCalledWith('完成了', '');
    unlisten();
  });

  it('开始说话时停止正在进行的朗读', async () => {
    const unlisten = await useVoiceStore.getState().init();
    const handler = handlers.at(-1)!;

    handler({ method: 'voice.ptt', params: { state: 'down' } });
    await waitFor(() => expect(useVoiceStore.getState().recording).toBe(true));

    expect(stopSpeaking).toHaveBeenCalled();
    unlisten();
  });

  it('未允许发送语音时不调用识别服务', async () => {
    vi.mocked(ensureEgressConsent).mockResolvedValue(false);
    const unlisten = await useVoiceStore.getState().init();
    const send = vi.spyOn(useChatStore.getState(), 'send').mockImplementation(() => undefined);
    const handler = handlers.at(-1)!;

    handler({ method: 'voice.ptt', params: { state: 'down' } });
    await waitFor(() => expect(useVoiceStore.getState().recording).toBe(true));
    handler({ method: 'voice.ptt', params: { state: 'up' } });

    await waitFor(() =>
      expect(useToastStore.getState().toasts.at(-1)?.message).toContain('未允许把语音发送'),
    );
    expect(aiStt).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    send.mockRestore();
    unlisten();
  });

  it('连续听写：静音结束把文字放进输入框并继续听，不自动发送', async () => {
    const send = vi.spyOn(useChatStore.getState(), 'send').mockImplementation(() => undefined);

    useVoiceStore.getState().toggleContinuous();
    await waitFor(() => expect(useVoiceStore.getState().recording).toBe(true));
    const options = vi.mocked(startVoiceRecording).mock.calls.at(-1)?.[0];
    expect(typeof options?.onSilenceEnd).toBe('function');

    options?.onSilenceEnd?.();
    await waitFor(() => expect(useVoiceStore.getState().dictationText).toBe('打开设置'));
    await waitFor(() => expect(vi.mocked(startVoiceRecording)).toHaveBeenCalledTimes(2));
    expect(useVoiceStore.getState().continuous).toBe(true);
    expect(send).not.toHaveBeenCalled();

    vi.mocked(stopSpeaking).mockClear();
    useVoiceStore.getState().toggleContinuous();
    expect(useVoiceStore.getState().continuous).toBe(false);
    expect(stopSpeaking).toHaveBeenCalledOnce();
    send.mockRestore();
  });

  it('连续语音：静音幻觉不发送，继续听', async () => {
    vi.mocked(aiStt).mockResolvedValueOnce({
      text: '(字幕製作:貝爾)',
      protocol: 'openai',
      model: 'whisper-1',
      ms: 80,
    });
    const send = vi.spyOn(useChatStore.getState(), 'send').mockImplementation(() => undefined);

    useVoiceStore.getState().toggleContinuous();
    await waitFor(() => expect(useVoiceStore.getState().recording).toBe(true));
    const options = vi.mocked(startVoiceRecording).mock.calls.at(-1)?.[0];

    options?.onSilenceEnd?.();
    await waitFor(() => expect(vi.mocked(startVoiceRecording)).toHaveBeenCalledTimes(2));
    expect(send).not.toHaveBeenCalled();
    expect(useToastStore.getState().toasts).toHaveLength(0);
    expect(useVoiceStore.getState().continuous).toBe(true);

    useVoiceStore.getState().toggleContinuous();
    send.mockRestore();
  });

  it('连续语音：没检测到说话时不发送也不提示', async () => {
    vi.mocked(startVoiceRecording).mockResolvedValue({
      ...recorder,
      stop: vi.fn(() =>
        Promise.resolve({
          wavBase64: '',
          durationMs: 0,
          hasSpeech: false,
          speechAfterSnapshot: false,
          sampleRate: 16000,
        }),
      ),
    });
    const send = vi.spyOn(useChatStore.getState(), 'send').mockImplementation(() => undefined);

    useVoiceStore.getState().toggleContinuous();
    await waitFor(() => expect(useVoiceStore.getState().recording).toBe(true));
    const options = vi.mocked(startVoiceRecording).mock.calls.at(-1)?.[0];

    options?.onSilenceEnd?.();
    await waitFor(() => expect(vi.mocked(startVoiceRecording)).toHaveBeenCalledTimes(2));
    expect(send).not.toHaveBeenCalled();
    expect(useToastStore.getState().toasts).toHaveLength(0);
    expect(useVoiceStore.getState().continuous).toBe(true);

    useVoiceStore.getState().toggleContinuous();
    send.mockRestore();
  });

  it('本地协议不询问外发同意，也不要求 Base URL', async () => {
    useVoiceStore.setState({
      protocol: 'local',
      model: 'whisper:small',
      baseUrl: '',
      apiKey: '',
    });
    const unlisten = await useVoiceStore.getState().init();
    const handler = handlers.at(-1)!;

    handler({ method: 'voice.ptt', params: { state: 'down' } });
    await waitFor(() => expect(useVoiceStore.getState().recording).toBe(true));
    handler({ method: 'voice.ptt', params: { state: 'up' } });

    await waitFor(() => expect(useVoiceStore.getState().dictationText).toBe('打开设置'));
    expect(ensureEgressConsent).not.toHaveBeenCalled();
    expect(aiStt).toHaveBeenCalledWith(
      expect.objectContaining({ protocol: 'local', model: 'sensevoice:int8', baseUrl: '' }),
    );
    unlisten();
  });

  it('静音幻觉文本不发送到会话', async () => {
    vi.mocked(aiStt).mockResolvedValueOnce({
      text: '(字幕:貝爾)',
      protocol: 'openai',
      model: 'whisper-1',
      ms: 80,
    });
    const unlisten = await useVoiceStore.getState().init();
    const send = vi.spyOn(useChatStore.getState(), 'send').mockImplementation(() => undefined);
    const handler = handlers.at(-1)!;

    handler({ method: 'voice.ptt', params: { state: 'down' } });
    await waitFor(() => expect(useVoiceStore.getState().recording).toBe(true));
    handler({ method: 'voice.ptt', params: { state: 'up' } });

    await waitFor(() =>
      expect(useToastStore.getState().toasts.at(-1)?.message).toContain('没听清'),
    );
    expect(send).not.toHaveBeenCalled();
    send.mockRestore();
    unlisten();
  });

  it('听写不会启动 HTTP/实时电话，也不把文字交给 Agent', async () => {
    useDualBrainStore.setState({ enabled: true });
    const httpStart = vi.spyOn(useHttpAutomationStore.getState(), 'start').mockResolvedValue(undefined);
    const liveStart = vi.spyOn(useLiveVideoStore.getState(), 'start').mockResolvedValue(undefined);
    const submitTask = vi.spyOn(useChatStore.getState(), 'submitTask');
    const unlisten = await useVoiceStore.getState().init();
    const handler = handlers.at(-1)!;

    handler({ method: 'voice.ptt', params: { state: 'down' } });
    await waitFor(() => expect(useVoiceStore.getState().recording).toBe(true));
    handler({ method: 'voice.ptt', params: { state: 'up' } });
    await waitFor(() => expect(useVoiceStore.getState().dictationText).toBe('打开设置'));

    expect(httpStart).not.toHaveBeenCalled();
    expect(liveStart).not.toHaveBeenCalled();
    expect(submitTask).not.toHaveBeenCalled();
    httpStart.mockRestore();
    liveStart.mockRestore();
    submitTask.mockRestore();
    unlisten();
  });

  it('电话进行中：按住说话和连续听写都不抢麦克风、不打断电话', async () => {
    const interrupt = vi.fn();
    useLiveVideoStore.setState({ active: true, phase: 'listening', interrupt } as never);
    const unlisten = await useVoiceStore.getState().init();
    const handler = handlers.at(-1)!;

    handler({ method: 'voice.ptt', params: { state: 'down' } });
    handler({ method: 'voice.ptt', params: { state: 'up' } });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(startVoiceRecording).not.toHaveBeenCalled();
    expect(interrupt).not.toHaveBeenCalled();
    expect(useVoiceStore.getState().recording).toBe(false);

    useVoiceStore.getState().toggleContinuous();
    expect(useVoiceStore.getState().continuous).toBe(false);
    expect(useToastStore.getState().toasts.at(-1)?.message).toBe('电话进行中，直接在电话里说话');
    unlisten();
  });
});
