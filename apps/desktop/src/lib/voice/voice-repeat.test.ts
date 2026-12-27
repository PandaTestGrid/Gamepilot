import { describe, expect, it } from 'vitest';

import { base64ToArrayBuffer, playRepeatedVoice, REPEAT_PITCH } from './voice-repeat';

describe('变声复读', () => {
  it('以更高的音调播放录音', () => {
    expect(REPEAT_PITCH).toBeGreaterThan(1);
  });

  it('将 WAV base64 解码为音频字节', () => {
    const buffer = base64ToArrayBuffer('UklGRg==');
    expect(Array.from(new Uint8Array(buffer))).toEqual([0x52, 0x49, 0x46, 0x46]);
  });

  it('无音频环境时给出明确错误', async () => {
    await expect(playRepeatedVoice('UklGRg==')).rejects.toThrow('当前环境不支持音频播放');
  });
});
