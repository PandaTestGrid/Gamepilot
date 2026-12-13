/** 设置 → 操作模型：只放模型配置（启停/实时键位在右侧「操作模型」面板）。 */
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { ActionModelSettings } from '@/layout/settings/ActionModelSettings';
import { DEFAULT_ACTION_CONFIG, useActionModelStore } from '@/stores/actionModel.store';
import { useGameProfileStore } from '@/stores/gameProfile.store';

beforeEach(() => {
  localStorage.clear();
  useActionModelStore.setState({ config: DEFAULT_ACTION_CONFIG, running: false, error: null });
  useGameProfileStore.setState({ profiles: [], activeId: null });
});

describe('操作模型设置', () => {
  it('渲染模型配置字段', () => {
    render(<ActionModelSettings />);
    expect(screen.getByTestId('action-model-base-url')).toHaveValue('http://127.0.0.1:8001/v1');
    expect(screen.getByTestId('action-model-id')).toHaveValue('gamescaling');
    expect(screen.getByTestId('action-model-mode')).toHaveValue('llamacpp');
    expect(screen.getByTestId('action-model-game-rules')).toBeInTheDocument();
  });

  it('画质可调并写入配置', () => {
    render(<ActionModelSettings />);
    const select = screen.getByTestId('action-model-max-side');
    expect(select).toHaveValue('960');
    fireEvent.change(select, { target: { value: '640' } });
    expect(useActionModelStore.getState().config.maxSide).toBe(640);
  });

  it('这里不放启停按钮（运行在右侧面板）', () => {
    render(<ActionModelSettings />);
    expect(screen.queryByTestId('action-model-start')).toBeNull();
    expect(screen.queryByTestId('action-model-stop')).toBeNull();
  });
});
