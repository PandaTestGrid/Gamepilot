import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';

import { LiveVoiceSettings } from '@/layout/settings/LiveVoiceSettings';
import { useAiModelsStore } from '@/stores/aiModels.store';
import { useLiveVideoStore } from '@/stores/liveVideo.store';

beforeEach(() => {
  window.localStorage.clear();
  useLiveVideoStore.setState({
    profiles: [
      {
        id: 'modelbest-minicpm-o',
        label: '小钢炮',
        baseUrl: 'https://api.modelbest.cn',
        apiKey: '',
        model: 'MiniCPM-o-5.5',
      },
    ],
    activeProfileId: 'modelbest-minicpm-o',
    baseUrl: 'https://api.modelbest.cn',
    apiKey: '',
    model: 'MiniCPM-o-5.5',
  });
  useAiModelsStore.setState({
    models: [
      {
        id: 'agent-1',
        label: 'Agent 主模型',
        baseUrl: 'https://example.invalid/v1',
        apiKey: 'test',
        model: 'agent',
        reasoningEffort: 'auto',
      },
    ],
    activeId: 'agent-1',
  });
});

describe('音视频双工设置', () => {
  it('保存 ModelBest 双工模型参数', async () => {
    const user = userEvent.setup();
    render(<LiveVoiceSettings />);

    expect(screen.getByText('双工模型')).toBeInTheDocument();
    expect(screen.getByTestId('live-video-agent')).toHaveTextContent('Agent 主模型');
    expect(screen.queryByRole('button', { name: '音频双工' })).toBeNull();
    await user.type(screen.getByTestId('live-video-api-key'), 'key');
    expect(useLiveVideoStore.getState().apiKey).toBe('key');
    expect(window.localStorage.getItem('gamepilot.live-video.v1')).toContain('key');
  });

  it('可新增、编辑、切换和删除多套双工模型配置', async () => {
    const user = userEvent.setup();
    render(<LiveVoiceSettings />);
    expect(screen.getByTestId('live-video-profile')).toHaveDisplayValue('小钢炮');

    await user.click(screen.getByTestId('live-video-profile-add'));
    await user.clear(screen.getByTestId('live-video-profile-label'));
    await user.type(screen.getByTestId('live-video-profile-label'), 'Google Live');
    await user.type(screen.getByTestId('live-video-model'), 'gemini-live-1');
    await user.type(screen.getByTestId('live-video-base-url'), 'https://generativelanguage.googleapis.com');
    await user.type(screen.getByTestId('live-video-api-key'), 'AQ.google');

    const created = useLiveVideoStore.getState();
    expect(created.profiles).toHaveLength(2);
    const google = created.profiles.find((item) => item.label === 'Google Live');
    expect(google).toMatchObject({
      baseUrl: 'https://generativelanguage.googleapis.com',
      apiKey: 'AQ.google',
      model: 'gemini-live-1',
    });
    expect(created.activeProfileId).toBe(google?.id);

    const select = screen.getByTestId('live-video-profile');
    await user.selectOptions(select, 'modelbest-minicpm-o');
    expect(useLiveVideoStore.getState()).toMatchObject({
      activeProfileId: 'modelbest-minicpm-o',
      baseUrl: 'https://api.modelbest.cn',
      model: 'MiniCPM-o-5.5',
      apiKey: '',
    });
    expect(screen.getByTestId('live-video-profile-label')).toHaveValue('小钢炮');

    await user.selectOptions(select, google?.id ?? '');
    expect(screen.getByTestId('live-video-model')).toHaveValue('gemini-live-1');
    expect(screen.getByTestId('live-video-api-key')).toHaveValue('AQ.google');

    await user.click(screen.getByTestId('live-video-profile-delete'));
    expect(useLiveVideoStore.getState().profiles).toHaveLength(1);
    expect(useLiveVideoStore.getState().model).toBe('MiniCPM-o-5.5');
  });
});
