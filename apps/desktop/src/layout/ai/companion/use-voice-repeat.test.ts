import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useVoiceRepeat } from './use-voice-repeat';

const mocks = vi.hoisted(() => ({
  startVoiceRecording: vi.fn(),
  playRepeatedVoice: vi.fn(),
  toast: vi.fn(),
}));

vi.mock('@/lib/voice/recorder', () => ({
  startVoiceRecording: mocks.startVoiceRecording,
}));
vi.mock('@/lib/voice/voice-repeat', () => ({
  playRepeatedVoice: mocks.playRepeatedVoice,
}));
vi.mock('@/stores/toast.store', () => ({
  useToastStore: { getState: () => ({ push: mocks.toast }) },
}));

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('按住说话变声复读', () => {
  it('录完音后变调播放，播放结束回到空闲', async () => {
    const cancel = vi.fn();
    const stop = vi.fn().mockResolvedValue({
      wavBase64: 'UklGRg==',
      durationMs: 400,
      hasSpeech: true,
      speechAfterSnapshot: false,
      sampleRate: 16000,
    });
    mocks.startVoiceRecording.mockResolvedValue({ analyser: null, cancel, snapshot: vi.fn(), stop });
    const analyser = {} as AnalyserNode;
    const done = deferred<void>();
    const playbackStop = vi.fn();
    mocks.playRepeatedVoice.mockResolvedValue({ analyser, done: done.promise, stop: playbackStop });

    const { result } = renderHook(() => useVoiceRepeat());
    act(() => result.current.start());
    expect(result.current.phase).toBe('recording');
    await waitFor(() => expect(mocks.startVoiceRecording).toHaveBeenCalledOnce());
    await act(async () => {
      await Promise.resolve();
    });
    act(() => result.current.stop());
    await waitFor(() => expect(result.current.phase).toBe('playing'));
    expect(mocks.playRepeatedVoice).toHaveBeenCalledWith('UklGRg==');
    expect(result.current.analyser).toBe(analyser);

    await act(async () => {
      done.resolve();
      await done.promise;
    });
    await waitFor(() => expect(result.current.phase).toBe('idle'));
    expect(result.current.analyser).toBeNull();
  });

  it('静音录音不播放并提示重说', async () => {
    const stop = vi.fn().mockResolvedValue({
      wavBase64: '',
      durationMs: 0,
      hasSpeech: false,
      speechAfterSnapshot: false,
      sampleRate: 16000,
    });
    mocks.startVoiceRecording.mockResolvedValue({ analyser: null, cancel: vi.fn(), snapshot: vi.fn(), stop });
    const { result } = renderHook(() => useVoiceRepeat());
    act(() => result.current.start());
    await waitFor(() => expect(mocks.startVoiceRecording).toHaveBeenCalledOnce());
    await act(async () => {
      await Promise.resolve();
    });
    act(() => result.current.stop());
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('没听清，再说一次'));
    expect(mocks.playRepeatedVoice).not.toHaveBeenCalled();
    expect(result.current.phase).toBe('idle');
  });

  it('麦克风还没打开就松手会直接取消录音', async () => {
    const recording = deferred<{ analyser: null; cancel: () => void; snapshot: () => Promise<never>; stop: () => Promise<never> }>();
    mocks.startVoiceRecording.mockReturnValue(recording.promise);
    const cancel = vi.fn();
    const { result } = renderHook(() => useVoiceRepeat());
    act(() => result.current.start());
    act(() => result.current.stop());
    await act(async () => {
      recording.resolve({ analyser: null, cancel, snapshot: vi.fn(), stop: vi.fn() });
      await recording.promise;
    });
    await waitFor(() => expect(cancel).toHaveBeenCalledOnce());
    expect(result.current.phase).toBe('idle');
  });
});
