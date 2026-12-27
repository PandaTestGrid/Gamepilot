import { render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LiveWaveform } from '@/components/ui/live-waveform';

let frames: FrameRequestCallback[] = [];

beforeEach(() => {
  frames = [];
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.push(callback);
    return frames.length;
  });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    beginPath: vi.fn(),
    roundRect: vi.fn(),
    fill: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('ElevenLabs UI LiveWaveform 适配', () => {
  it('绘制传入录音 analyser 的真实频谱，不再次申请麦克风', async () => {
    const getByteFrequencyData = vi.fn((data: Uint8Array) => data.fill(180));
    const analyser = {
      frequencyBinCount: 128,
      getByteFrequencyData,
    } as unknown as AnalyserNode;
    const getUserMedia = vi.fn();
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });

    const view = render(
      <LiveWaveform active analyser={analyser} fadeEdges={false} updateRate={0} />,
    );
    await waitFor(() => expect(frames.length).toBeGreaterThan(0));
    for (const frame of [...frames]) frame(100);

    expect(getByteFrequencyData).toHaveBeenCalled();
    expect(getUserMedia).not.toHaveBeenCalled();
    view.unmount();
  });
});
