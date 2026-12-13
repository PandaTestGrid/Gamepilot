import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Snapshot } from './types';
import { useYoloMarking } from './use-yolo-marking';
import { previewYolo, recordingFrameAt } from '@/lib/rpc';

vi.mock('@/lib/rpc', () => ({ previewYolo: vi.fn(), recordingFrameAt: vi.fn() }));
vi.mock('@/stores/session.store', () => ({
  useSessionStore: (select: (state: object) => unknown) => select({ touch: vi.fn() }),
}));
const preview = vi.mocked(previewYolo);
const response = (targetId?: string) => ({
  dets: [{ class: 'enemy', conf: 0.9, bbox: [0, 0, 20, 20] as [number, number, number, number] }],
  ms: 1, inferMs: 1, queueMs: 0, device: 'cpu', width: 100, height: 100,
  ...(targetId ? { targetId } : {}),
});
const snapshot: Snapshot = { url: 'data:image/png;base64,exact-visible-pixels', width: 100, height: 100 };
const prompts: [] = [];
function setup(source: 'live' | 'video' = 'video', classes?: readonly string[], initial: Snapshot | null = snapshot) {
  const setPreview = vi.fn();
  const setRunning = vi.fn();
  const setLocalError = vi.fn();
  const setVideoCursor = vi.fn();
  const setSnapshot = vi.fn();
  const previewIdRef = { current: 'live-preview-id' };
  const setRoi = vi.fn();
  const setFrameNote = vi.fn();
  const rendered = renderHook(({ frame }: { frame: Snapshot | null }) => useYoloMarking({
    deviceId: 'device', open: true, label: 'enemy', markLabel: 'enemy', detectMode: true,
    detectionSource: source, detectionClasses: classes, snapshot: frame, running: true,
    videoTake: null, setVideoCursor, setSnapshot,
    setRunning, setPreview, setLocalError, setRoi, setFrameNote, previewIdRef,
    textPrompts: prompts,
    conf: 0.2, iou: 0.5, imgsz: 640, tile: false, tileSize: 640, roi: null,
    displayW: 100, displayH: 100,
  }), { initialProps: { frame: initial } });
  return { ...rendered, setPreview, setRunning, setLocalError, setVideoCursor, setSnapshot };
}
afterEach(() => { vi.useRealTimers(); vi.resetAllMocks(); });

it('detects exact current image once with all selected classes and no recording or cursor mutation', async () => {
  vi.useFakeTimers();
  preview.mockImplementation((_id, request) => Promise.resolve(response(request.targetId)));
  const hook = setup('video', ['enemy', 'friend']);
  await act(async () => { await Promise.resolve(); });
  expect(preview).toHaveBeenCalledTimes(1);
  expect(preview).toHaveBeenCalledWith('device', expect.objectContaining({
    targetImage: snapshot.url, freeze: true, classes: ['enemy', 'friend'],
  }));
  expect(typeof preview.mock.calls[0]?.[1].targetId).toBe('string');
  expect(recordingFrameAt).not.toHaveBeenCalled();
  expect(hook.setVideoCursor).not.toHaveBeenCalled();
  expect(hook.setSnapshot).not.toHaveBeenCalled();
  expect(hook.setRunning).toHaveBeenLastCalledWith(false);
  expect(hook.setPreview).toHaveBeenLastCalledWith(expect.objectContaining({ dets: response().dets }));
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(preview).toHaveBeenCalledTimes(1);
});

it('uses the label fallback only when classes are omitted', async () => {
  preview.mockImplementation((_id, request) => Promise.resolve(response(request.targetId)));
  setup();
  await act(async () => { await Promise.resolve(); });
  expect(preview).toHaveBeenCalledWith('device', expect.objectContaining({ classes: ['enemy'] }));
});

it('rejects an explicitly empty class selection instead of accidentally detecting all classes', () => {
  const hook = setup('video', []);
  expect(preview).not.toHaveBeenCalled();
  expect(hook.setLocalError).toHaveBeenLastCalledWith('请先选择检测类别');
  expect(hook.setRunning).toHaveBeenLastCalledWith(false);
});

it('reports missing current pixels without falling back to recording or live capture', () => {
  const hook = setup('video', ['enemy'], null);
  expect(preview).not.toHaveBeenCalled();
  expect(recordingFrameAt).not.toHaveBeenCalled();
  expect(hook.setLocalError).toHaveBeenLastCalledWith(expect.stringContaining('没有可检测的画面'));
  expect(hook.setRunning).toHaveBeenLastCalledWith(false);
});

it('ignores results from the previous snapshot and only shows the replacement frame result', async () => {
  const pending: Array<() => void> = [];
  preview.mockImplementation((_id, request) => new Promise((resolve) => {
    pending.push(() => resolve(response(request.targetId)));
  }));
  const hook = setup('video', ['enemy']);
  hook.rerender({ frame: { ...snapshot, url: 'replacement' } });
  expect(preview).toHaveBeenCalledTimes(2);
  hook.setPreview.mockClear();
  await act(async () => { pending[0]?.(); await Promise.resolve(); });
  expect(hook.setPreview).not.toHaveBeenCalled();
  expect(hook.setRunning).not.toHaveBeenCalled();
  await act(async () => { pending[1]?.(); await Promise.resolve(); });
  expect(hook.setPreview).toHaveBeenCalledTimes(1);
  expect(hook.setRunning).toHaveBeenLastCalledWith(false);
});

it('rejects a mismatched target identity and ignores completion after unmount', async () => {
  preview.mockResolvedValue(response('wrong-target'));
  const hook = setup('video', ['enemy']);
  await act(async () => { await Promise.resolve(); });
  expect(hook.setLocalError).toHaveBeenLastCalledWith('检测结果与当前帧不匹配');
  hook.unmount();
  let finish!: () => void;
  preview.mockImplementation((_id, request) => new Promise((resolve) => { finish = () => resolve(response(request.targetId)); }));
  const second = setup('video', ['enemy']);
  second.unmount(); second.setPreview.mockClear();
  await act(async () => { finish(); await Promise.resolve(); });
  expect(second.setPreview).not.toHaveBeenCalled();
  expect(second.setRunning).not.toHaveBeenCalled();
});

it('keeps live polling at 30ms without frozen targets or snapshot-triggered restarts', async () => {
  vi.useFakeTimers();
  preview.mockResolvedValue(response());
  const hook = setup('live', ['enemy', 'friend']);
  await act(async () => { await Promise.resolve(); });
  expect(preview).toHaveBeenCalledTimes(1);
  expect(preview).toHaveBeenCalledWith('device', expect.objectContaining({ freeze: false, classes: ['enemy', 'friend'] }));
  expect(preview.mock.calls[0]?.[1]).not.toHaveProperty('targetImage');
  hook.rerender({ frame: { ...snapshot, url: 'changed-live-snapshot' } });
  expect(preview).toHaveBeenCalledTimes(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(29); });
  expect(preview).toHaveBeenCalledTimes(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(preview).toHaveBeenCalledTimes(2);
  expect(hook.setRunning).not.toHaveBeenCalled();
});
