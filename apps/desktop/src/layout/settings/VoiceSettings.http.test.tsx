import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';

import { VoiceSettings } from '@/layout/settings/VoiceSettings';
import { useAiModelsStore } from '@/stores/aiModels.store';
import { useDualBrainStore } from '@/stores/dualBrain.store';
import { useLiveVideoStore } from '@/stores/liveVideo.store';
import { useVoiceHudStore } from '@/stores/voiceHud.store';
import { useVoiceModelStore } from '@/stores/voiceModel.store';
import { useVoiceStore } from '@/stores/voice.store';

const model = {
  id: 'vision-model',
  label: 'DeepSeek V4',
  baseUrl: 'https://tokenapi.happyelements.net',
  apiKey: '',
  model: 'deepseek/deepseek-v4-flash',
};

beforeEach(() => {
  window.localStorage.clear();
  useVoiceModelStore.setState({ protocol: 'realtime' });
  useDualBrainStore.getState().setEnabled(false);
  useAiModelsStore.setState({ models: [model], activeId: model.id });
  useVoiceStore.setState({ protocol: 'auto', model: '', baseUrl: '', apiKey: '', language: '' });
  useVoiceHudStore.setState({ visible: false, bubbleEnabled: true });
  useLiveVideoStore.setState({
    active: false,
    phase: 'idle',
    apiKey: '',
    baseUrl: 'https://api.modelbest.cn',
    model: 'MiniCPM-o-5.5',
  });
});

describe('HTTP LLM 语音模型设置', () => {
  it('选择 HTTP LLM 后直接配置当前 AI 模型的地址、视觉模型和 Key', async () => {
    const user = userEvent.setup();
    render(<VoiceSettings />);

    await user.click(screen.getByTestId('voice-protocol-http'));

    expect(useVoiceModelStore.getState().protocol).toBe('http');
    expect(screen.getByTestId('voice-http-base-url')).toHaveValue(
      'https://tokenapi.happyelements.net',
    );
    expect(screen.getByTestId('voice-http-model')).toHaveValue('deepseek/deepseek-v4-flash');
    expect(screen.queryByTestId('live-video-api-key')).toBeNull();

    await user.clear(screen.getByTestId('voice-http-base-url'));
    await user.type(screen.getByTestId('voice-http-base-url'), 'https://gateway.example');
    await user.type(screen.getByTestId('voice-http-api-key'), 'sk-test');
    const saved = useAiModelsStore.getState().models[0];
    expect(saved?.baseUrl).toBe('https://gateway.example');
    expect(saved?.apiKey).toBe('sk-test');

    await user.click(screen.getByTestId('voice-http-api-key-clear'));
    expect(useAiModelsStore.getState().models[0]?.apiKey).toBe('');
  });

  it('协议选择不同执行器；后台 Agent 必须明确选择', async () => {
    const user = userEvent.setup();
    render(<VoiceSettings />);
    await user.click(screen.getByRole('button', { name: '双工 · 实时直控' }));
    expect(window.localStorage.getItem('gamepilot.dual-brain.v1')).toBe('1');
    expect(screen.queryByTestId('live-video-agent')).toBeNull();
    await user.click(screen.getByTestId('voice-protocol-http'));
    expect(screen.getByRole('button', { name: '单工 · 快执行与复核' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByTestId('voice-protocol-google'));
    expect(screen.getByRole('button', { name: '双工 · 实时直控' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('button', { name: '后台 Agent' }));
    await user.click(screen.getByTestId('voice-protocol-http'));
    expect(useDualBrainStore.getState().enabled).toBe(false);
    expect(window.localStorage.getItem('gamepilot.dual-brain.v1')).toBe('0');
  });

  it('选择 OpenAI Realtime 协议并填入默认地址与模型', async () => {
    const user = userEvent.setup();
    render(<VoiceSettings />);

    await user.click(screen.getByTestId('voice-protocol-openai'));

    expect(useVoiceModelStore.getState().protocol).toBe('realtime');
    const live = useLiveVideoStore.getState();
    expect(live.baseUrl).toBe('https://api.openai.com/v1');
    expect(live.model).toBe('gpt-realtime');
    const active = live.profiles.find((item) => item.id === live.activeProfileId);
    expect(active?.label).toBe('OpenAI Realtime');
    expect(await screen.findByTestId('live-video-api-key')).toBeInTheDocument();
  });

  it('对话气泡按钮切换气泡显示并记住偏好', async () => {
    const user = userEvent.setup();
    render(<VoiceSettings />);
    const toggle = screen.getByTestId('voice-bubble-toggle');
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(toggle).toHaveTextContent('隐藏气泡');
    await user.click(toggle);
    expect(useVoiceHudStore.getState().bubbleEnabled).toBe(false);
    expect(window.localStorage.getItem('gamepilot.voice-hud.bubble.v1')).toBe('0');
    expect(screen.getByTestId('voice-bubble-toggle')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('voice-bubble-toggle')).toHaveTextContent('显示气泡');
  });

  it('画面浮层按钮切换可见状态并记住偏好', async () => {
    const user = userEvent.setup();
    render(<VoiceSettings />);
    const toggle = screen.getByTestId('voice-hud-toggle');
    expect(toggle).toHaveTextContent('显示浮层');
    await user.click(toggle);
    expect(await screen.findByTestId('voice-hud-toggle')).toHaveTextContent('隐藏浮层');
    expect(useVoiceHudStore.getState().visible).toBe(true);
    expect(window.localStorage.getItem('gamepilot.voice-hud.v1')).toBe('1');
    await user.click(screen.getByTestId('voice-hud-toggle'));
    expect(await screen.findByTestId('voice-hud-toggle')).toHaveTextContent('显示浮层');
    expect(useVoiceHudStore.getState().visible).toBe(false);
  });

  it('切回小钢炮恢复实时模型配置', async () => {
    const user = userEvent.setup();
    render(<VoiceSettings />);
    await user.click(screen.getByTestId('voice-protocol-http'));

    await user.click(screen.getByTestId('voice-protocol-modelbest'));

    expect(useVoiceModelStore.getState().protocol).toBe('realtime');
    expect(await screen.findByTestId('live-video-api-key')).toBeInTheDocument();
  });

  it('保存并应用时校验 HTTP LLM 所需的 AI 模型', async () => {
    const user = userEvent.setup();
    useAiModelsStore.setState({ models: [], activeId: null });
    render(<VoiceSettings />);
    await user.click(screen.getByTestId('voice-protocol-http'));
    expect(screen.getByText(/未配置视觉模型/)).toBeInTheDocument();

    await user.click(screen.getByTestId('voice-save-apply'));
    expect(screen.getByTestId('voice-apply-status')).toHaveTextContent('HTTP LLM 需要 API Base URL 和视觉模型');
  });
});
