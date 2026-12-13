import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useYoloSession, type YoloSessionControls } from './use-yolo-session';
import { recognizerDetail } from '@/lib/rpc';
import type { ExampleMark } from './types';

vi.mock('@/lib/rpc', () => ({ frameMeta: vi.fn(() => Promise.resolve({ count: 0 })), recognizerDetail: vi.fn() }));
const mark: ExampleMark = { id: 'a', sample: false, label: '目标', rect: [0, 0, 1, 1], enabled: true, image: 'image', width: 10, height: 10, color: '#fff' };
function controls(patch: Partial<YoloSessionControls>): YoloSessionControls {
  const setters = Object.fromEntries(['setDataLoaded', 'onClose', 'resetMarking', 'setLabelOverride', 'setDetectClasses', 'setConf', 'setSearch', 'setRoi', 'setImgsz', 'setTile', 'setTileSize', 'setIou', 'setMarks', 'setTextPrompts', 'setRunning', 'setPreview', 'setSaving', 'setSnapshot', 'setFollowing', 'setPlaying', 'setCursorAt', 'setLocalError', 'setFrameNote', 'setModelNote', 'captureSnapshot', 'showFrame', 'resetRecordings', 'create', 'update'].map((name) => [name, vi.fn()]));
  return { ...setters, deviceId: '', open: false, editLabel: null, isEditMode: false, detectMode: false, detectionClasses: [], annotationMode: false,
    allMarks: [mark], enabledMarks: [], textPrompts: [], canSave: true, label: '目标', conf: .3, search: 'full', imgsz: 640, tile: false, tileSize: 640, roi: null, running: false, playing: false, following: false,
    media: { clear: vi.fn() } as unknown as YoloSessionControls['media'],
    timelineTake: null, playbackFps: 8, cursorRef: { current: 0 }, sessionRef: { current: 0 }, previewIdRef: { current: '' }, frameSeqRef: { current: 0 }, bufferRef: { current: null }, lastIndexRef: { current: null }, ...patch } as YoloSessionControls;
}

describe('editor session save boundaries', () => {
  it('dataset saves annotations without a device or recognizer mutation and retains edits', async () => {
    const onSaveDataset = vi.fn(async () => {});
    const ctrl = controls({ editorMode: 'dataset', onSaveDataset });
    const { result } = renderHook(() => useYoloSession(ctrl));
    await act(() => result.current.submit());
    expect(onSaveDataset).toHaveBeenCalledWith([mark], undefined);
    expect(ctrl.create).not.toHaveBeenCalled();
    expect(ctrl.update).not.toHaveBeenCalled();
    expect(ctrl.setMarks).not.toHaveBeenCalled();
    expect(ctrl.onClose).not.toHaveBeenCalled();
  });
  it('restores full recording resources and includes unannotated takes in explicit saves', async () => {
    const takes = [{ id: 'take-1', recordingId: 'private-recording', label: '录制 1', indices: [0, 5], createdAt: 1 }];
    const restoreDatasetRecordings = vi.fn();
    const onSaveDataset = vi.fn(async () => {});
    const ctrl = controls({ editorMode: 'dataset', open: true, initialDatasetRecordings: takes, datasetRecordings: takes, restoreDatasetRecordings, onSaveDataset });
    const { result } = renderHook(() => useYoloSession(ctrl));
    await waitFor(() => expect(restoreDatasetRecordings).toHaveBeenCalledWith(takes, 'take-1'));
    await act(() => result.current.submit());
    expect(onSaveDataset).toHaveBeenCalledWith([mark], takes);
  });
  it('does not restore stale initial recordings when initialization callbacks are replayed', async () => {
    vi.useFakeTimers();
    try {
      const restore = vi.fn();
      const ctrl = controls({ editorMode: 'dataset', datasetId: 'one', open: true, initialDatasetRecordings: [], restoreDatasetRecordings: restore });
      const { rerender } = renderHook((value) => useYoloSession(value), { initialProps: ctrl });
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(restore).toHaveBeenCalledTimes(1);
      const replayed = vi.fn();
      rerender({ ...ctrl, restoreDatasetRecordings: replayed });
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(replayed).not.toHaveBeenCalled();
      rerender({ ...ctrl, datasetId: 'two', restoreDatasetRecordings: replayed });
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(replayed).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });
  it('physical connection changes do not reset the loaded dataset media session', async () => {
    const restore = vi.fn();
    const ctrl = controls({ editorMode: 'dataset', datasetId: 'one', mediaSessionId: 'dataset-media:one', open: true, initialDatasetMarks: [mark], restoreDatasetRecordings: restore });
    const { rerender } = renderHook((value) => useYoloSession(value), { initialProps: ctrl });
    await waitFor(() => expect(restore).toHaveBeenCalledOnce());
    rerender({ ...ctrl, deviceId: 'connected' });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    expect(restore).toHaveBeenCalledOnce();
    expect(ctrl.setMarks).toHaveBeenCalledOnce();
  });
  it('failed dataset save retains marks and reports a retryable error', async () => {
    const ctrl = controls({ editorMode: 'dataset', onSaveDataset: vi.fn(() => Promise.reject(new Error('offline'))) });
    const { result } = renderHook(() => useYoloSession(ctrl));
    await act(() => result.current.submit());
    expect(ctrl.setLocalError).toHaveBeenCalledWith(expect.stringContaining('offline'));
    expect(ctrl.setMarks).not.toHaveBeenCalled();
    expect(ctrl.update).not.toHaveBeenCalled();
  });
  it('dataset initialization never loads recognizer detail, even with a legacy edit label', async () => {
    const ctrl = controls({ editorMode: 'dataset', open: true, editLabel: 'legacy', isEditMode: true, initialDatasetMarks: [mark] });
    renderHook(() => useYoloSession(ctrl));
    await waitFor(() => expect(ctrl.setMarks).toHaveBeenCalledWith([mark]));
    expect(recognizerDetail).not.toHaveBeenCalled();
  });
});
