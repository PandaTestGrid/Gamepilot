import { describe, expect, it } from 'vitest';

import {
  VOICE_SAMPLE_RATE,
  bytesToBase64,
  concatFloat32,
  encodeWavPcm16,
  resampleLinear,
  trimSilence,
} from '@/lib/voice/wav';

describe('语音 WAV 编码', () => {
  it('拼接收到的 PCM 块', () => {
    const out = concatFloat32([new Float32Array([0.5, 0.25]), new Float32Array([0.125])]);
    expect(Array.from(out)).toEqual([0.5, 0.25, 0.125]);
  });

  it('按目标采样率重采样长度', () => {
    const input = new Float32Array(4800);
    expect(resampleLinear(input, 48000, 16000).length).toBe(1600);
    expect(resampleLinear(input, 16000, 16000)).toBe(input);
  });

  it('生成合法的 16-bit 单声道 WAV', () => {
    const wav = encodeWavPcm16(new Float32Array([0, 0.5, -0.5]), VOICE_SAMPLE_RATE);
    const view = new DataView(wav.buffer);
    const text = (offset: number, length: number): string =>
      String.fromCharCode(...wav.subarray(offset, offset + length));

    expect(view.byteLength).toBe(44 + 3 * 2);
    expect(text(0, 4)).toBe('RIFF');
    expect(text(8, 4)).toBe('WAVE');
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(VOICE_SAMPLE_RATE);
    expect(view.getUint16(34, true)).toBe(16);
    expect(view.getUint32(40, true)).toBe(6);
    expect(view.getInt16(46, true)).toBeGreaterThan(0);
  });

  it('base64 编码可逆', () => {
    const bytes = new Uint8Array([0, 1, 2, 253, 254, 255]);
    const encoded = bytesToBase64(bytes);
    expect(Array.from(atob(encoded), (char) => char.charCodeAt(0))).toEqual(Array.from(bytes));
  });

  it('静音录音不再送识别，首尾静音被裁掉', () => {
    const sampleRate = 16000;
    const silent = new Float32Array(sampleRate);
    expect(trimSilence(silent, sampleRate).hasSpeech).toBe(false);

    const spoken = new Float32Array(sampleRate * 0.5);
    for (let index = sampleRate * 0.1; index < sampleRate * 0.4; index += 1) {
      spoken[index] = 0.2;
    }
    const trimmed = trimSilence(spoken, sampleRate, { marginMs: 0 });
    expect(trimmed.hasSpeech).toBe(true);
    expect(trimmed.samples.length).toBeGreaterThan(sampleRate * 0.2);
    expect(trimmed.samples.length).toBeLessThan(spoken.length);
  });
});
