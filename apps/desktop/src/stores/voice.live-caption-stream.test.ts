/** 真实流式字幕：喂入麦克风音频后，Local 识别结果实时进入语音 store。 */
import { waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { aiStt } from '@/lib/rpc';
import { startVoiceRecording } from '@/lib/voice/recorder';
import { useAiModelsStore } from '@/stores/aiModels.store';
import { useChatStore } from '@/stores/chat.store';
import { useToastStore } from '@/stores/toast.store';
import { useVoiceModelStore } from '@/stores/voiceModel.store';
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

function speechFrame(): Float32Array {
  const frame = new Float32Array(320);
  for (let index = 0; index < frame.length; index += 1) {
    frame[index] = 0.2 * Math.sin((2 * Math.PI * 440 * index) / 16000);
  }
  return frame;
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  handlers.length = 0;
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
  vi.mocked(aiStt).mockResolvedValue({
    text: '实时字幕',
    protocol: 'local',
    model: 'sensevoice:int8',
    ms: 30,
  });
});

describe('语音流式字幕', () => {
  it('真实音频进入 LiveInputTranscript 后更新 liveText，最终文本放进输入框', async () => {
    const unlisten = await useVoiceStore.getState().init();
    const send = vi.spyOn(useChatStore.getState(), 'send').mockImplementation(() => undefined);
    const handler = handlers.at(-1)!;

    handler({ method: 'voice.ptt', params: { state: 'down' } });
    await waitFor(() => expect(useVoiceStore.getState().recording).toBe(true));

    const options = vi.mocked(startVoiceRecording).mock.calls.at(-1)?.[0];
    expect(typeof options?.onAudio).toBe('function');
    for (let index = 0; index < 24; index += 1) {
      options?.onAudio?.(speechFrame(), 16000);
    }

    await waitFor(() => expect(useVoiceStore.getState().liveText).toBe('实时字幕'));

    handler({ method: 'voice.ptt', params: { state: 'up' } });
    await waitFor(() => expect(useVoiceStore.getState().dictationText).toBe('实时字幕'));
    expect(useVoiceStore.getState().lastDictation).toBe('实时字幕');
    await waitFor(() => expect(useVoiceStore.getState().transcribing).toBe(false));
    expect(useVoiceStore.getState().liveText).toBe('');
    expect(send).not.toHaveBeenCalled();
    send.mockRestore();
    unlisten();
  });
});
