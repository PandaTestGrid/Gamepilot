/** HTTP LLM 语音听写：识别结果只放进主输入框，不提交 Agent、不带截图、不启动电话。 */
import { waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { annotatedFrameDataUrl } from '@/lib/device/annotated-frame';
import { aiStt } from '@/lib/rpc';
import { startVoiceRecording } from '@/lib/voice/recorder';
import { useAiModelsStore } from '@/stores/aiModels.store';
import { useChatStore } from '@/stores/chat.store';
import { useDeviceStore } from '@/stores/device.store';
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
vi.mock('@/lib/ai/egress-consent', () => ({
  ensureEgressConsent: vi.fn(() => Promise.resolve(true)),
}));
vi.mock('@/lib/device/annotated-frame', () => ({
  annotatedFrameDataUrl: vi.fn(() => Promise.resolve('data:image/jpeg;base64,MARKED')),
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
  useVoiceModelStore.setState({ protocol: 'http' });
  useDeviceStore.setState({ activeId: 'device-1' });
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
  });
  vi.mocked(startVoiceRecording).mockResolvedValue(recorder);
  vi.mocked(aiStt).mockResolvedValue({ text: '点这个按钮', protocol: 'openai', model: 'whisper-1', ms: 80 });
  vi.mocked(annotatedFrameDataUrl).mockResolvedValue('data:image/jpeg;base64,MARKED');
});

describe('HTTP LLM 语音听写', () => {
  it('HTTP LLM 下听写也只产出输入文字，不提交 Agent、不附带画面、不启动电话', async () => {
    useVoiceModelStore.setState({ protocol: 'http' });
    const unlisten = await useVoiceStore.getState().init();
    const submitTask = vi.spyOn(useChatStore.getState(), 'submitTask');
    const send = vi.spyOn(useChatStore.getState(), 'send').mockImplementation(() => undefined);
    const handler = handlers.at(-1)!;

    handler({ method: 'voice.ptt', params: { state: 'down' } });
    await waitFor(() => expect(useVoiceStore.getState().recording).toBe(true));
    handler({ method: 'voice.ptt', params: { state: 'up' } });

    await waitFor(() => expect(useVoiceStore.getState().dictationText).toBe('点这个按钮'));
    expect(useVoiceStore.getState().lastDictation).toBe('点这个按钮');
    expect(submitTask).not.toHaveBeenCalled();
    expect(annotatedFrameDataUrl).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(useChatStore.getState().messages).toHaveLength(0);
    expect(useVoiceStore.getState().continuous).toBe(false);
    submitTask.mockRestore();
    send.mockRestore();
    unlisten();
  });
});
