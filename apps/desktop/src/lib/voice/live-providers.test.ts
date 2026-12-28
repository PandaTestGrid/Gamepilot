import { describe, expect, it } from 'vitest';

import { liveProviderOf, liveProviderPreset } from './live-providers';

describe('双工服务商预设', () => {
  it('按 Base URL 识别内置服务商', () => {
    expect(liveProviderOf('https://api.modelbest.cn')).toBe('modelbest');
    expect(liveProviderOf('https://generativelanguage.googleapis.com')).toBe('google');
    expect(liveProviderOf('https://gateway.example.com/v1')).toBe('custom');
    expect(liveProviderOf('')).toBe('custom');
  });

  it('Google Live 提供可切换的实时模型', () => {
    const google = liveProviderPreset('google');
    expect(google?.baseUrl).toBe('https://generativelanguage.googleapis.com');
    expect(google?.defaultModel).toBe('gemini-live-1');
    expect(google?.models).toContain('gemini-live-1');
    expect(google?.models).toContain('gemini-4-live');
  });
});
