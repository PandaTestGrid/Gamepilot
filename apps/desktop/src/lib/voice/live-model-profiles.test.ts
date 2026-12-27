import { describe, expect, it } from 'vitest';

import {
  DEFAULT_LIVE_PROFILE,
  LIVE_CONFIG_STORAGE_KEY,
  LIVE_PROFILES_STORAGE_KEY,
  createLiveProfileId,
  inferLiveProfileLabel,
  isOpenAIRealtimeBase,
  loadLiveProfiles,
  saveLiveProfiles,
} from './live-model-profiles';

function storage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    values,
  };
}

describe('双工模型配置迁移', () => {
  it('没有旧配置时默认使用小钢炮', () => {
    const snapshot = loadLiveProfiles(storage());
    expect(snapshot.profiles).toEqual([DEFAULT_LIVE_PROFILE]);
    expect(snapshot.activeId).toBe(DEFAULT_LIVE_PROFILE.id);
    expect(snapshot.profiles[0]).toMatchObject({ label: '小钢炮', model: 'MiniCPM-o-5.5' });
  });

  it('旧的 ModelBest 单配置合并进小钢炮', () => {
    const snapshot = loadLiveProfiles(
      storage({
        [LIVE_CONFIG_STORAGE_KEY]: JSON.stringify({
          baseUrl: 'https://api.modelbest.cn',
          apiKey: 'mb-key',
          model: 'MiniCPM-o-5.5',
        }),
      }),
    );
    expect(snapshot.profiles).toHaveLength(1);
    expect(snapshot.profiles[0]).toMatchObject({ label: '小钢炮', apiKey: 'mb-key' });
    expect(snapshot.activeId).toBe(DEFAULT_LIVE_PROFILE.id);
  });

  it('旧的 Google 单配置保留为第二个配置，并默认切回小钢炮', () => {
    const snapshot = loadLiveProfiles(
      storage({
        [LIVE_CONFIG_STORAGE_KEY]: JSON.stringify({
          baseUrl: 'https://generativelanguage.googleapis.com',
          apiKey: 'AQ.google',
          model: 'gemini-live-1',
        }),
      }),
    );
    expect(snapshot.profiles).toHaveLength(2);
    expect(snapshot.activeId).toBe(DEFAULT_LIVE_PROFILE.id);
    expect(snapshot.profiles.find((item) => item.label === 'Google Live')).toMatchObject({
      baseUrl: 'https://generativelanguage.googleapis.com',
      apiKey: 'AQ.google',
      model: 'gemini-live-1',
    });
  });

  it('保存后按 activeId 恢复，生成的 id 不重复', () => {
    const target = storage();
    const profiles = [
      DEFAULT_LIVE_PROFILE,
      { id: 'custom-1', label: 'GPT 网关', baseUrl: 'https://gw.example/v1', apiKey: 'k', model: 'gpt-x' },
    ];
    saveLiveProfiles(target, { profiles, activeId: 'custom-1' });
    const restored = loadLiveProfiles(target);
    expect(restored.activeId).toBe('custom-1');
    expect(restored.profiles).toHaveLength(2);
    expect(createLiveProfileId(profiles)).not.toBe('custom-1');
    expect(createLiveProfileId(profiles)).not.toBe(DEFAULT_LIVE_PROFILE.id);
    expect(target.values.has(LIVE_PROFILES_STORAGE_KEY)).toBe(true);
  });

  it('识别 OpenAI Realtime 地址并推断提供方标签', () => {
    expect(isOpenAIRealtimeBase('https://api.openai.com/v1')).toBe(true);
    expect(isOpenAIRealtimeBase('wss://api.openai.com/v1/realtime')).toBe(true);
    expect(isOpenAIRealtimeBase('https://api.modelbest.cn')).toBe(false);
    expect(inferLiveProfileLabel('https://api.openai.com/v1', 'gpt-realtime')).toBe('OpenAI Realtime');
    expect(inferLiveProfileLabel('https://api.modelbest.cn', 'MiniCPM-o-5.5')).toBe('小钢炮');
    expect(inferLiveProfileLabel('https://gw.example/v1', 'gpt-realtime')).toBe('gpt-realtime');
  });
});
