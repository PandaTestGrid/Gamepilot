/** 设置 → AI 模型：可添加任意 OpenAI 兼容模型（模型名自由填）。 */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AiModelSettings } from '@/layout/settings/AiModelSettings';
import { useAiAgentStore } from '@/stores/aiAgent.store';
import { useAiModelsStore } from '@/stores/aiModels.store';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(() => Promise.resolve({})) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(() => Promise.resolve(() => undefined)) }));

beforeEach(() => {
  window.localStorage.clear();
  useAiModelsStore.setState({ models: [], activeId: null });
  useAiAgentStore.setState({ maxToolTurns: 8 });
});

describe('AI 模型设置', () => {
  it('添加模型：名称 / Base URL / Key / 模型 ID 都进 store', async () => {
    const user = userEvent.setup();
    render(<AiModelSettings />);

    await user.type(screen.getByTestId('ai-model-label'), 'DeepSeek');
    await user.type(screen.getByTestId('ai-model-base-url'), 'https://api.deepseek.com/v1');
    await user.type(screen.getByTestId('ai-model-key'), 'sk-123');
    await user.type(screen.getByTestId('ai-model-id'), 'deepseek-chat');
    await user.click(screen.getByTestId('ai-model-save'));

    const models = useAiModelsStore.getState().models;
    expect(models).toHaveLength(1);
    expect(models[0]).toMatchObject({
      label: 'DeepSeek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'sk-123',
      model: 'deepseek-chat',
    });
    expect(screen.getByText('DeepSeek')).toBeInTheDocument();
    expect(useAiModelsStore.getState().activeId).toBe(models[0]?.id);
  });

  it('模型 ID 可以留空（用服务端默认模型）', async () => {
    const user = userEvent.setup();
    render(<AiModelSettings />);

    await user.type(screen.getByTestId('ai-model-label'), '本地 Ollama');
    await user.type(screen.getByTestId('ai-model-base-url'), 'http://localhost:11434/v1');
    await user.click(screen.getByTestId('ai-model-save'));

    expect(useAiModelsStore.getState().models[0]?.model).toBe('');
  });

  it('工具调用轮数可设为不限，取消后恢复默认上限', async () => {
    const user = userEvent.setup();
    render(<AiModelSettings />);

    expect(screen.getByTestId('ai-max-tool-turns')).toHaveValue(8);
    await user.click(screen.getByTestId('ai-unlimited-tool-turns'));
    expect(useAiAgentStore.getState().maxToolTurns).toBe(0);
    expect(screen.queryByTestId('ai-max-tool-turns')).toBeNull();

    await user.click(screen.getByTestId('ai-unlimited-tool-turns'));
    expect(useAiAgentStore.getState().maxToolTurns).toBe(8);
    expect(screen.getByTestId('ai-max-tool-turns')).toHaveValue(8);
  });
});
