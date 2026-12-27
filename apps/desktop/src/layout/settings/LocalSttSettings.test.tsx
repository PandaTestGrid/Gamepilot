import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { LocalSttSettings } from '@/layout/settings/LocalSttSettings';
import { VoiceSettings } from '@/layout/settings/VoiceSettings';
import { useLiveVideoStore } from '@/stores/liveVideo.store';
import { useVoiceStore } from '@/stores/voice.store';
import { aiSttLocalInstall, aiSttLocalStatus } from '@/lib/rpc';

const listeners: Array<(notification: { method: string; params: Record<string, unknown> }) => void> = [];

vi.mock('@/lib/rpc', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  aiSttLocalStatus: vi.fn(),
  aiSttLocalInstall: vi.fn(),
  onEngineNotification: vi.fn(
    (handler: (notification: { method: string; params: Record<string, unknown> }) => void) => {
      listeners.push(handler);
      return Promise.resolve(() => undefined);
    },
  ),
}));

beforeEach(() => {
  vi.clearAllMocks();
  listeners.length = 0;
  useVoiceStore.setState({
    baseUrl: '',
    apiKey: '',
    model: '',
    protocol: 'auto',
    language: '',
    early: 'auto',
    speakReplies: false,
    recording: false,
    transcribing: false,
    continuous: false,
  });
  useLiveVideoStore.setState({
    active: false,
    phase: 'idle',
    apiKey: '',
    baseUrl: 'https://api.modelbest.cn',
    model: 'MiniCPM-o-5.5',
  });
  vi.mocked(aiSttLocalStatus).mockResolvedValue({
    models: [
      { spec: 'sensevoice:int8', installed: false, sizeBytes: 241_753_838, downloadedBytes: 0 },
    ],
    runtimeAvailable: true,
  });
  vi.mocked(aiSttLocalInstall).mockResolvedValue({ started: true });
});

describe('本地语音设置', () => {
  it('显示模型状态并触发下载', async () => {
    const user = userEvent.setup();
    render(<LocalSttSettings />);

    expect(await screen.findByText(/未安装/)).toBeInTheDocument();
    await user.click(screen.getByTestId('voice-local-download'));
    expect(aiSttLocalInstall).toHaveBeenCalledWith('sensevoice:int8');
    act(() => listeners.at(-1)?.({
      method: 'ai.stt.local.progress',
      params: { spec: 'sensevoice:int8', state: 'loading', progress: 100 },
    }));
    expect(screen.getByText('加载中…')).toBeInTheDocument();
    expect(screen.queryByText('已安装')).toBeNull();
  });

  it('切换为本地协议时隐藏 Base URL 并默认 SenseVoiceSmall INT8', async () => {
    const user = userEvent.setup();
    render(<VoiceSettings />);

    await user.selectOptions(screen.getByTestId('voice-protocol'), 'local');

    expect(useVoiceStore.getState().model).toBe('sensevoice:int8');
    expect(await screen.findByRole('option', { name: 'SenseVoiceSmall (INT8)' })).toBeInTheDocument();
    expect(screen.queryByText(/Whisper/)).toBeNull();
    expect(screen.queryByTestId('voice-base-url')).toBeNull();
    expect(await screen.findByTestId('voice-local-model')).toBeInTheDocument();
  });

  it('自动协议下模型名填 whisper:small 时切到本地协议', async () => {
    render(<VoiceSettings />);
    fireEvent.change(screen.getByTestId('voice-model'), {
      target: { value: 'whisper:small' },
    });

    expect(useVoiceStore.getState().protocol).toBe('local');
    expect(useVoiceStore.getState().model).toBe('sensevoice:int8');
    expect(await screen.findByTestId('voice-local-model')).toBeInTheDocument();
  });
});
