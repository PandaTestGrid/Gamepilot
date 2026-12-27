import { describe, expect, it } from 'vitest';

import { VoiceActivityDetector, frameDbfs } from '@/lib/voice/vad';

function detector(overrides: Partial<ConstructorParameters<typeof VoiceActivityDetector>[0]> = {}) {
  return new VoiceActivityDetector({
    thresholdDbfs: -45,
    minSpeechMs: 150,
    pauseMs: 250,
    silenceEndMs: 900,
    ...overrides,
  });
}

describe('语音活动检测', () => {
  it('连续说话达到最小时长才算开始说话', () => {
    const vad = detector();
    expect(vad.push(-30, 50).speechStarted).toBe(false);
    expect(vad.push(-30, 50).speechStarted).toBe(false);
    expect(vad.push(-30, 50).speechStarted).toBe(true);
    expect(vad.hasSpeech).toBe(true);
  });

  it('断续的短暂噪声累计超过阈值也不触发', () => {
    const vad = detector();
    for (let index = 0; index < 10; index += 1) {
      expect(vad.push(-30, 40).speechStarted).toBe(false);
      expect(vad.push(-70, 40).speechStarted).toBe(false);
    }
    expect(vad.hasSpeech).toBe(false);
  });

  it('安静时不会触发 pause 或 silenceEnd', () => {
    const vad = detector();
    for (let index = 0; index < 40; index += 1) {
      const frame = vad.push(-70, 50);
      expect(frame.pause).toBe(false);
      expect(frame.silenceEnd).toBe(false);
    }
  });

  it('说话后静音分别触发一次 pause 与 silenceEnd', () => {
    const vad = detector();
    for (let index = 0; index < 3; index += 1) {
      vad.push(-30, 50);
    }
    let pause = 0;
    let silenceEnd = 0;
    for (let index = 0; index < 40; index += 1) {
      const frame = vad.push(-70, 50);
      if (frame.pause) pause += 1;
      if (frame.silenceEnd) silenceEnd += 1;
    }
    expect(pause).toBe(1);
    expect(silenceEnd).toBe(1);
  });

  it('快照后再次说话会标记快照过期', () => {
    const vad = detector();
    for (let index = 0; index < 3; index += 1) {
      vad.push(-30, 50);
    }
    for (let index = 0; index < 6; index += 1) {
      vad.push(-70, 50);
    }
    expect(vad.speechAfterSnapshot).toBe(false);
    vad.push(-30, 50);
    expect(vad.speechAfterSnapshot).toBe(true);
  });

  it('计算 PCM 帧的 dBFS', () => {
    expect(frameDbfs(new Float32Array(100))).toBeLessThan(-100);
    expect(frameDbfs(new Float32Array(100).fill(0.5))).toBeCloseTo(-6.02, 1);
  });
});
