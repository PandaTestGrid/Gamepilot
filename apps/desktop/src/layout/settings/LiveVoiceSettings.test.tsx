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
    expect(screen.getByTestId('live-video-provider')).toHaveDisplayValue('小钢炮');
    expect(screen.getByTestId('live-video-model')).toHaveDisplayValue('MiniCPM-o-5.5');
    await user.type(screen.getByTestId('live-video-api-key'), 'key');
    expect(useLiveVideoStore.getState().apiKey).toBe('key');
    expect(window.localStorage.getItem('gamepilot.live-video.v1')).toContain('key');
  });

  it('切换服务商会自动填充对应的 URL 与实时模型', async () => {
    const user = userEvent.setup();
    render(<LiveVoiceSettings />);

    await user.click(screen.getByTestId('live-video-profile-add'));
    expect(screen.getByTestId('live-video-profile-label')).toHaveValue('新配置');
    expect(screen.getByTestId('live-video-provider')).toHaveDisplayValue('自定义');

    await user.selectOptions(screen.getByTestId('live-video-provider'), 'google');
    const active = useLiveVideoStore.getState();
    expect(active).toMatchObject({
      baseUrl: 'https://generativelanguage.googleapis.com',
      model: 'gemini-live-1',
    });
    const google = active.profiles.find((item) => item.id === active.activeProfileId);
    expect(google?.label).toBe('Google Live');
    expect(screen.getByTestId('live-video-profile')).toHaveDisplayValue('Google Live');
    expect(screen.getByTestId('live-video-model')).toHaveDisplayValue('gemini-live-1');
    expect(screen.getByTestId('live-video-base-url')).toHaveValue('https://generativelanguage.googleapis.com');

    await user.selectOptions(screen.getByTestId('live-video-model'), 'gemini-4-live');
    expect(useLiveVideoStore.getState().model).toBe('gemini-4-live');

    await user.selectOptions(screen.getByTestId('live-video-model'), '__custom__');
    await user.type(screen.getByTestId('live-video-model-custom'), 'gemini-live-preview');
    expect(useLiveVideoStore.getState().model).toBe('gemini-live-preview');
  });

  it('可新增、编辑、切换和删除多套双工模型配置', async () => {
    const user = userEvent.setup();
    render(<LiveVoiceSettings />);
    expect(screen.getByTestId('live-video-profile')).toHaveDisplayValue('小钢炮');

    await user.click(screen.getByTestId('live-video-profile-add'));
    await user.clear(screen.getByTestId('live-video-profile-label'));
    await user.type(screen.getByTestId('live-video-profile-label'), 'Google Live');
    await user.selectOptions(screen.getByTestId('live-video-provider'), 'google');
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
    expect(screen.getByTestId('live-video-model')).toHaveDisplayValue('gemini-live-1');
    expect(screen.getByTestId('live-video-api-key')).toHaveValue('AQ.google');

    await user.click(screen.getByTestId('live-video-profile-delete'));
    expect(useLiveVideoStore.getState().profiles).toHaveLength(1);
    expect(useLiveVideoStore.getState().model).toBe('MiniCPM-o-5.5');
  });
});
