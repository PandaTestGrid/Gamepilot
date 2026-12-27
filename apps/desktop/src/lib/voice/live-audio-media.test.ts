import { describe, expect, it } from 'vitest';

import {
  base64ToPcmFloat32,
  float32ToBase64,
  pcmBytesToFloat32,
  pcm16leBytesToFloat32,
} from '@/lib/voice/live-audio-media';

describe('实时音频 PCM 编解码', () => {
  it('Float32 little-endian 往返不丢精度', () => {
    const input = new Float32Array([0, 0.5, -0.25, 1]);
    const restored = base64ToPcmFloat32(float32ToBase64(input));
    expect(Array.from(restored)).toEqual(Array.from(input));
  });

  it('忽略不足一个 Float32 的尾部字节', () => {
    expect(Array.from(pcmBytesToFloat32(new Uint8Array([0, 0, 0, 0, 1])))).toEqual([0]);
  });

  it('兼容带 data URL 前缀的返回音频', () => {
    const encoded = float32ToBase64(new Float32Array([0.25, -0.5]));
    expect(Array.from(base64ToPcmFloat32(`data:audio/pcm;base64,${encoded}`))).toEqual([0.25, -0.5]);
  });

  it('将 Google Live 的 16 位 PCM 转为可播放浮点采样', () => {
    const pcm = new Uint8Array([0, 0, 0, 64, 0, 192]);
    const samples = pcm16leBytesToFloat32(pcm);
    expect(samples[0]).toBe(0);
    expect(samples[1]).toBeCloseTo(0.5, 3);
    expect(samples[2]).toBe(-0.5);
  });
});
