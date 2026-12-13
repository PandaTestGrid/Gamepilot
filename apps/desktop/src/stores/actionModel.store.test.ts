/** 操作模型配置：默认值 + update 持久化。 */
import { beforeEach, describe, expect, it } from 'vitest';

import { DEFAULT_ACTION_CONFIG, useActionModelStore } from '@/stores/actionModel.store';

beforeEach(() => {
  localStorage.clear();
  useActionModelStore.setState({ config: DEFAULT_ACTION_CONFIG, running: false, error: null });
});

describe('操作模型配置', () => {
  it('默认指向本机 GameScaling（llamacpp）', () => {
    expect(DEFAULT_ACTION_CONFIG.baseUrl).toBe('http://127.0.0.1:8001/v1');
    expect(DEFAULT_ACTION_CONFIG.model).toBe('gamescaling');
    expect(DEFAULT_ACTION_CONFIG.mode).toBe('llamacpp');
    expect(DEFAULT_ACTION_CONFIG.historyLen).toBe(5);
  });

  it('update 写回 store 并持久化', () => {
    useActionModelStore.getState().update({ gameName: 'City Arena', historyLen: 3 });
    expect(useActionModelStore.getState().config.gameName).toBe('City Arena');
    expect(useActionModelStore.getState().config.historyLen).toBe(3);
    const raw = localStorage.getItem('gamepilot.action-model.v1');
    expect(raw).toContain('City Arena');
  });
});
