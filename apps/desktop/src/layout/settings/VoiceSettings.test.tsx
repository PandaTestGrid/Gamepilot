import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';

import { VoiceSettings } from '@/layout/settings/VoiceSettings';
import { useLiveVideoStore } from '@/stores/liveVideo.store';
import { useVoiceStore } from '@/stores/voice.store';

beforeEach(() => {
  window.localStorage.clear();
  useVoiceStore.setState({ protocol: 'auto', model: '', apiKey: '', baseUrl: '', language: '' });
  useLiveVideoStore.setState({
    active: false,
    phase: 'idle',
    apiKey: '',
    baseUrl: 'https://api.modelbest.cn',
    model: 'MiniCPM-o-5.5',
  });
});

describe('语音设置', () => {
  it('同时展示语音识别和双工配置，不再要求切换工作模式', async () => {
    const user = userEvent.setup();
    render(<VoiceSettings />);

    expect(screen.getByText('语音识别')).toBeInTheDocument();
    expect(screen.getByText('双工模型')).toBeInTheDocument();
    expect(screen.getByTestId('voice-protocol')).toBeInTheDocument();
    expect(screen.getByTestId('live-video-api-key')).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: '语音工作模式' })).toBeNull();
    expect(screen.queryByTestId('voice-active-mode')).toBeNull();

    await user.type(screen.getByTestId('live-video-api-key'), 'key');
    expect(useLiveVideoStore.getState().apiKey).toBe('key');
    expect(useVoiceStore.getState().apiKey).toBe('');
  });
});
