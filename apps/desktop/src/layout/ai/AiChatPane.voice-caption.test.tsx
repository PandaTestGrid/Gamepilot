/** 听写时，AI 输入栏在手动草稿后预览实时文字；识别完成后追加进草稿，不自动发送。 */
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AiChatPane } from '@/layout/ai/AiChatPane';
import { useAiModelsStore } from '@/stores/aiModels.store';
import { useChatStore } from '@/stores/chat.store';
import { useDeviceStore } from '@/stores/device.store';
import { useDryRunStore } from '@/stores/dryRun.store';
import { useLiveVideoStore } from '@/stores/liveVideo.store';
import { useUiStore } from '@/stores/ui.store';
import { useVoiceModelStore } from '@/stores/voiceModel.store';
import { useVoiceStore } from '@/stores/voice.store';

vi.mock('@/lib/rpc', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    aiChat: vi.fn(() => Promise.resolve({ requestId: 'test' })),
    aiChatCancel: vi.fn(() => Promise.resolve({ cancelled: true })),
    fetchFrameDataUrl: vi.fn(() => Promise.resolve(null)),
    listExtensions: vi.fn(() => Promise.resolve({ extensions: [], root: '' })),
    runExtensionCommand: vi.fn(() => Promise.resolve({ result: null })),
    onEngineNotification: vi.fn(() => Promise.resolve(() => undefined)),
  };
});
vi.mock('@/components/ui/live-waveform', () => ({
  LiveWaveform: () => <div data-testid="ai-live-waveform" />,
}));

beforeEach(() => {
  window.localStorage.clear();
  useChatStore.getState().clear();
  useChatStore.setState({
    messages: [],
    history: [],
    permission: 'full',
    activeRequestId: null,
    streamingId: null,
    busy: false,
  });
  useAiModelsStore.setState({ models: [], activeId: null });
  useDeviceStore.setState({ activeId: '', devices: [] });
  useDryRunStore.setState({ enabled: false, markers: {} });
  useUiStore.setState({ chatOpen: true, settingsOpen: false });
  useVoiceModelStore.setState({ protocol: 'realtime' });
  useVoiceStore.setState({
    recording: false,
    transcribing: false,
    continuous: false,
    analyser: null,
    liveText: '',
  });
  useLiveVideoStore.setState({
    active: false,
    phase: 'idle',
    sessionId: null,
    analyser: null,
    activity: null,
    feedback: null,
    transcript: [],
    apiKey: '',
  });
});

describe('输入栏语音实时文字', () => {
  it('说话时在手动草稿后预览实时识别结果，识别完成后追加进草稿', async () => {
    const user = userEvent.setup();
    render(<AiChatPane />);
    const input = screen.getByTestId('ai-chat-input');
    await user.type(input, '手输草稿');
    expect(input).toHaveValue('手输草稿');

    act(() => {
      useVoiceStore.setState({ recording: true, liveText: '打开设' });
    });
    expect(input).toHaveValue('手输草稿 打开设');
    expect(input).toHaveProperty('readOnly', true);

    act(() => {
      useVoiceStore.setState({ liveText: '打开设置' });
    });
    expect(input).toHaveValue('手输草稿 打开设置');

    act(() => {
      useVoiceStore.setState({ recording: false, transcribing: false, liveText: '' });
    });
    expect(input).toHaveValue('手输草稿');
    expect(input).toHaveProperty('readOnly', false);

    act(() => {
      useVoiceStore.setState({ dictationText: '打开设置', lastDictation: '打开设置' });
    });
    expect(input).toHaveValue('手输草稿 打开设置');
    expect(useVoiceStore.getState().dictationText).toBe('');
    expect(useVoiceStore.getState().lastDictation).toBe('打开设置');
  });
});
