/** 普通语音的实时文字：流式结果先在输入栏显示，再照常发送最终识别结果。 */
import { waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { aiStt } from '@/lib/rpc';
import { startVoiceRecording } from '@/lib/voice/recorder';
import { useAiModelsStore } from '@/stores/aiModels.store';
import { useChatStore } from '@/stores/chat.store';
import { useToastStore } from '@/stores/toast.store';
import { useVoiceModelStore } from '@/stores/voiceModel.store';
import { useVoiceStore } from '@/stores/voice.store';

const { handlers, caption, observed, stopped } = vi.hoisted(() => ({
  handlers: [] as Array<(notification: { method: string; params: Record<string, unknown> }) => void>,
  caption: { options: null as { onUpdate: (update: { id: string; text: string; final: boolean }) => void } | null },
  observed: vi.fn(),
  stopped: vi.fn(),
}));

vi.mock('@/lib/voice/live-input-transcription', () => ({
  LiveInputTranscript: class {
    constructor(options: { onUpdate: (update: { id: string; text: string; final: boolean }) => void }) {
      caption.options = options;
    }
    observe(samples: Float32Array, sampleRate: number): void {
      observed(samples, sampleRate);
    }
    stop(): void {
      stopped();
    }
  },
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
  handlers.length = 0;
  caption.options = null;
  observed.mockClear();
  stopped.mockClear();
  useVoiceModelStore.setState({ protocol: 'realtime' });
  useAiModelsStore.setState({ models: [], activeId: null });
  useVoiceStore.setState({
    protocol: 'local',
    model: 'sensevoice:int8',
    baseUrl: '',
    apiKey: '',
    language: '',
    early: 'auto',
    speakReplies: false,
    recording: false,
    transcribing: false,
    continuous: false,
    analyser: null,
    liveText: '',
  });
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
  vi.mocked(startVoiceRecording).mockResolvedValue(recorder);
  vi.mocked(aiStt).mockResolvedValue({ text: '打开设置', protocol: 'local', model: 'sensevoice:int8', ms: 30 });
});

describe('语音实时文字', () => {
  it('输入的实时结果随说话更新，停止后清空实时文字并把最终文本放进输入框', async () => {
    const unlisten = await useVoiceStore.getState().init();
    const send = vi.spyOn(useChatStore.getState(), 'send').mockImplementation(() => undefined);
    const handler = handlers.at(-1)!;

    handler({ method: 'voice.ptt', params: { state: 'down' } });
    await waitFor(() => expect(useVoiceStore.getState().recording).toBe(true));

    const start = vi.mocked(startVoiceRecording).mock.calls.at(-1)?.[0];
    start?.onAudio?.(new Float32Array(320), 16000);
    expect(observed).toHaveBeenCalledWith(expect.any(Float32Array), 16000);

    caption.options?.onUpdate({ id: 't1', text: '打开', final: false });
    expect(useVoiceStore.getState().liveText).toBe('打开');
    caption.options?.onUpdate({ id: 't1', text: '打开设置', final: true });
    expect(useVoiceStore.getState().liveText).toBe('打开设置');
    caption.options?.onUpdate({ id: 't2', text: '然后点确定', final: false });
    expect(useVoiceStore.getState().liveText).toBe('打开设置 然后点确定');

    handler({ method: 'voice.ptt', params: { state: 'up' } });
    await waitFor(() => expect(useVoiceStore.getState().dictationText).toBe('打开设置'));
    expect(useVoiceStore.getState().lastDictation).toBe('打开设置');
    await waitFor(() => expect(useVoiceStore.getState().transcribing).toBe(false));
    expect(useVoiceStore.getState().liveText).toBe('');
    expect(stopped).toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    send.mockRestore();
    unlisten();
  });

  it('取消收音会立刻清掉输入栏里的实时文字', async () => {
    const unlisten = await useVoiceStore.getState().init();
    const handler = handlers.at(-1)!;
    handler({ method: 'voice.ptt', params: { state: 'down' } });
    await waitFor(() => expect(useVoiceStore.getState().recording).toBe(true));

    caption.options?.onUpdate({ id: 't1', text: '取消我', final: false });
    expect(useVoiceStore.getState().liveText).toBe('取消我');

    useVoiceStore.getState().cancelRecording();
    expect(useVoiceStore.getState().liveText).toBe('');
    expect(useVoiceStore.getState().recording).toBe(false);
    unlisten();
  });
});
