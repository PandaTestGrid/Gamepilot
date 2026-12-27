/** HTTP LLM 语音模式：识别结果连同当前带标注画面交给本地 AI Agent。 */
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

describe('HTTP LLM 语音发送', () => {
  it('把带标注的画面和识别文本一起提交给 AI Agent，而不是普通文本消息', async () => {
    const unlisten = await useVoiceStore.getState().init();
    const submitTask = vi
      .spyOn(useChatStore.getState(), 'submitTask')
      .mockReturnValue({
        status: 'running',
        taskId: 'task-1',
        completion: Promise.resolve({ status: 'completed', text: '完成' }),
      });
    const send = vi.spyOn(useChatStore.getState(), 'send').mockImplementation(() => undefined);
    const handler = handlers.at(-1)!;

    handler({ method: 'voice.ptt', params: { state: 'down' } });
    await waitFor(() => expect(useVoiceStore.getState().recording).toBe(true));
    handler({ method: 'voice.ptt', params: { state: 'up' } });

    await waitFor(() => expect(submitTask).toHaveBeenCalledWith({
      text: '点这个按钮',
      images: ['data:image/jpeg;base64,MARKED'],
    }));
    expect(annotatedFrameDataUrl).toHaveBeenCalledWith('device-1');
    expect(send).not.toHaveBeenCalled();
    expect(useVoiceStore.getState().continuous).toBe(false);
    submitTask.mockRestore();
    send.mockRestore();
    unlisten();
  });
});
