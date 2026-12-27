/** 录音器集成测试：用假 AudioContext 喂 PCM 帧，验证噪声不误触发、真实说话才结束。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { startVoiceRecording, voiceCaptureSupported } from '@/lib/voice/recorder';

type AudioProcessHandler = (event: {
  inputBuffer: { getChannelData: (channel: number) => Float32Array };
}) => void;

class FakeProcessor {
  onaudioprocess: AudioProcessHandler | null = null;
  connect(): void {}
  disconnect(): void {}
}

class FakeAnalyser {
  fftSize = 0;
  smoothingTimeConstant = 0;
  connect(): void {}
  disconnect(): void {}
}

class FakeAudioContext {
  readonly sampleRate: number;
  readonly destination = {};
  constructor(options?: { sampleRate?: number }) {
    this.sampleRate = options?.sampleRate ?? 16000;
  }
  resume(): Promise<void> {
    return Promise.resolve();
  }
  createMediaStreamSource(): { connect: () => void; disconnect: () => void } {
    return { connect: () => undefined, disconnect: () => undefined };
  }
  createScriptProcessor(): FakeProcessor {
    processor = new FakeProcessor();
    return processor;
  }
  createAnalyser(): FakeAnalyser {
    analyser = new FakeAnalyser();
    return analyser;
  }
  createGain(): { gain: { value: number }; connect: () => void; disconnect: () => void } {
    return { gain: { value: 0 }, connect: () => undefined, disconnect: () => undefined };
  }
  close(): Promise<void> {
    return Promise.resolve();
  }
}

let processor: FakeProcessor | null = null;
let analyser: FakeAnalyser | null = null;
let getUserMedia: ReturnType<typeof vi.fn>;

function feedFrame(amplitude: number): void {
  const data = new Float32Array(1024).fill(amplitude);
  processor?.onaudioprocess?.({ inputBuffer: { getChannelData: () => data } });
}

async function tick(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe('录音器语音活动检测', () => {
  const originalAudioContext = (window as unknown as { AudioContext?: unknown }).AudioContext;
  const originalMediaDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');

  beforeEach(() => {
    processor = null;
    analyser = null;
    getUserMedia = vi.fn().mockResolvedValue({
      getTracks: () => [{ stop: vi.fn() }],
    });
    (window as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext;
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia,
      },
    });
  });

  afterEach(() => {
    (window as unknown as { AudioContext?: unknown }).AudioContext = originalAudioContext;
    if (originalMediaDevices) {
      Object.defineProperty(navigator, 'mediaDevices', originalMediaDevices);
    } else {
      delete (navigator as unknown as { mediaDevices?: unknown }).mediaDevices;
    }
  });

  it('环境支持检查通过', () => {
    expect(voiceCaptureSupported()).toBe(true);
  });

  it('把现有录音的 analyser 交给可视化，不另开麦克风', async () => {
    const recorder = await startVoiceRecording();
    expect(recorder.analyser).toBe(analyser);
    expect(analyser?.fftSize).toBe(256);
    expect(getUserMedia).toHaveBeenCalledOnce();
    recorder.cancel();
  });

  it('断续短噪声一直不触发静音结束，也不当成说话', async () => {
    const onPause = vi.fn();
    const onSilenceEnd = vi.fn();
    const recorder = await startVoiceRecording({ onPause, onSilenceEnd, pauseMs: 250, silenceEndMs: 900 });
    expect(processor).not.toBeNull();
    for (let index = 0; index < 10; index += 1) {
      feedFrame(0.1);
      feedFrame(0);
    }
    await tick();
    expect(onPause).not.toHaveBeenCalled();
    expect(onSilenceEnd).not.toHaveBeenCalled();

    for (let index = 0; index < 20; index += 1) {
      feedFrame(0);
    }
    await tick();
    expect(onSilenceEnd).not.toHaveBeenCalled();

    const result = await recorder.stop();
    expect(result.hasSpeech).toBe(false);
    expect(result.wavBase64).toBe('');
  });

  it('真实说话后静音约 0.9 秒才结束一次，并能编码出音频', async () => {
    const onPause = vi.fn();
    const onSilenceEnd = vi.fn();
    const recorder = await startVoiceRecording({ onPause, onSilenceEnd, pauseMs: 250, silenceEndMs: 900 });

    feedFrame(0.1);
    feedFrame(0.1);
    feedFrame(0.1);
    await tick();
    expect(onPause).not.toHaveBeenCalled();
    expect(onSilenceEnd).not.toHaveBeenCalled();

    for (let index = 0; index < 5; index += 1) {
      feedFrame(0);
    }
    await tick();
    expect(onPause).toHaveBeenCalledTimes(1);
    expect(onSilenceEnd).not.toHaveBeenCalled();

    for (let index = 0; index < 20; index += 1) {
      feedFrame(0);
    }
    await tick();
    expect(onSilenceEnd).toHaveBeenCalledTimes(1);

    const result = await recorder.stop();
    expect(result.hasSpeech).toBe(true);
    expect(result.wavBase64.length).toBeGreaterThan(0);
    expect(result.durationMs).toBeGreaterThan(0);
  });

  it('提前快照后没有新语音时快照不过期', async () => {
    let paused = false;
    const recorder = await startVoiceRecording({
      onPause: () => {
        paused = true;
      },
      pauseMs: 250,
    });
    for (let index = 0; index < 3; index += 1) {
      feedFrame(0.1);
    }
    for (let index = 0; index < 5; index += 1) {
      feedFrame(0);
    }
    await tick();
    expect(paused).toBe(true);
    const snapshot = await recorder.snapshot();
    expect(snapshot.hasSpeech).toBe(true);
    expect(snapshot.speechAfterSnapshot).toBe(false);

    feedFrame(0.1);
    const after = await recorder.stop();
    expect(after.speechAfterSnapshot).toBe(true);
  });
});
