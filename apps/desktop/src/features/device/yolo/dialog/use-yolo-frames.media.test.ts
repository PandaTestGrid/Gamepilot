import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { useYoloFrames } from './use-yolo-frames';

const mocks = vi.hoisted(() => ({ frame: vi.fn(), recording: vi.fn(), thumb: vi.fn() }));
vi.mock('@/lib/rpc', () => ({
  frameAt: mocks.frame,
  recordingFrameAt: mocks.recording,
  recordingThumbAt: mocks.thumb,
  frameMeta: vi.fn(),
}));
vi.mock('@/stores/session.store', () => ({ useSessionStore: { getState: () => ({ frames: {} }) } }));
beforeEach(() => {
  vi.clearAllMocks();
  mocks.frame.mockImplementation((_device: string, index: number) => Promise.resolve({ index, jpeg: 'live', width: 10, height: 10 }));
  mocks.recording.mockImplementation((_owner: string, _recording: string, index: number) => Promise.resolve({ index, jpeg: 'recorded', width: 10, height: 10 }));
});
it('routes restored media independently of disconnected physical device and retains it on reconnect', async () => {
  const sessionRef = { current: 0 };
  const options = { deviceId: 'stale-device', mediaSessionId: 'dataset-media:one', open: true, editLabel: null,
    sessionRef, previewIdRef: { current: '' }, takingRef: { current: null }, setPreview: vi.fn(), setFrameNote: vi.fn() };
  const { result, rerender } = renderHook((value) => useYoloFrames(value), { initialProps: options });
  await act(async () => { await result.current.showFrame(5, 'history', 'restored'); });
  expect(mocks.recording).toHaveBeenCalledExactlyOnceWith('dataset-media:one', 'restored', 5);
  expect(mocks.frame).not.toHaveBeenCalled();
  expect(result.current.snapshot).toMatchObject({ recordingId: 'restored', frameIndex: 5 });
  const generation = sessionRef.current;
  rerender({ ...options, deviceId: 'connected' });
  expect(sessionRef.current).toBe(generation);
  expect(result.current.snapshot).toMatchObject({ recordingId: 'restored', frameIndex: 5 });
  await act(async () => { await result.current.getFrame(8); });
  expect(mocks.frame).toHaveBeenCalledWith('connected', 8, { nearest: true });
});
