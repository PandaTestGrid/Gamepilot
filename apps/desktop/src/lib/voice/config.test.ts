import { describe, expect, it } from 'vitest';

import { EMPTY_VOICE_SETTINGS, isLoopbackUrl, normalizeLocalSettings, resolveVoiceConfig } from '@/lib/voice/config';

describe('语音识别配置解析', () => {
  it('迁移旧本地模型但不改变云端转写协议和模型名', () => {
    for (const model of ['whisper:small', 'whisper:turbo', 'sensevoice:int8']) {
      expect(normalizeLocalSettings({ ...EMPTY_VOICE_SETTINGS, model })).toMatchObject({
        protocol: 'local', model: 'sensevoice:int8',
      });
    }
    const cloud = { ...EMPTY_VOICE_SETTINGS, protocol: 'openai' as const, model: 'whisper-1' };
    expect(normalizeLocalSettings(cloud)).toEqual(cloud);
  });
  it('Base URL / Key 留空时回退到当前 AI 模型', () => {
    const result = resolveVoiceConfig(
      { ...EMPTY_VOICE_SETTINGS, model: 'gemini/gemini-3.1-flash-lite' },
      { baseUrl: 'https://tokenapi.example.com', apiKey: 'sk-model' },
    );
    expect(result).toEqual({
      ok: true,
      config: {
        baseUrl: 'https://tokenapi.example.com',
        apiKey: 'sk-model',
        model: 'gemini/gemini-3.1-flash-lite',
        protocol: 'auto',
        language: '',
      },
    });
  });

  it('没填模型时明确提示去设置里配置', () => {
    const result = resolveVoiceConfig(
      { ...EMPTY_VOICE_SETTINGS, baseUrl: 'https://x.test' },
      null,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain('设置 → 语音');
    }
  });

  it('没有 Base URL 时拒绝', () => {
    const result = resolveVoiceConfig({ ...EMPTY_VOICE_SETTINGS, model: 'whisper-1' }, null);
    expect(result.ok).toBe(false);
  });

  it('本地协议不需要 Base URL/Key，默认 SenseVoiceSmall INT8', () => {
    const result = resolveVoiceConfig(
      { ...EMPTY_VOICE_SETTINGS, protocol: 'local', model: '', baseUrl: '', apiKey: '' },
      null,
    );
    expect(result).toEqual({
      ok: true,
      config: {
        baseUrl: '',
        apiKey: '',
        model: 'sensevoice:int8',
        protocol: 'local',
        language: '',
      },
    });
  });

  it('自动协议 + 本地模型名直接按本地识别', () => {
    const result = resolveVoiceConfig(
      {
        ...EMPTY_VOICE_SETTINGS,
        protocol: 'auto',
        model: 'whisper:small',
        baseUrl: '',
        apiKey: '',
      },
      null,
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.config.protocol).toBe('local');
      expect(result.config.model).toBe('sensevoice:int8');
      expect(result.config.baseUrl).toBe('');
    }
  });

  it('只有本机回环地址算本地识别', () => {
    expect(isLoopbackUrl('http://127.0.0.1:8178/v1')).toBe(true);
    expect(isLoopbackUrl('http://localhost:8178/v1')).toBe(true);
    expect(isLoopbackUrl('https://tokenapi.example.com')).toBe(false);
    expect(isLoopbackUrl('not-a-url')).toBe(false);
  });
});
