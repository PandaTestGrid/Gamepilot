import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/rpc', () => ({ previewYolo: vi.fn(), recordingFrameAt: vi.fn() }));
vi.mock('@/stores/session.store', () => ({
  useSessionStore: (select: (state: object) => unknown) => select({ touch: vi.fn() }),
}));

import { MARK_COLORS, type ExampleMark } from './types';
import { type AdoptFrame, useYoloMarking } from './use-yolo-marking';
import type { YoloPreviewDet } from '@/lib/rpc';

const frame = (index: number): AdoptFrame => ({
  imageUrl: `frame-${index}`,
  recordingId: 'recording',
  frameIndex: index,
  width: 100,
  height: 100,
});
const det = (label = 'enemy', offset = 0, conf = 0.9): YoloPreviewDet => ({
  class: label,
  bbox: [offset, offset, offset + 20, offset + 20],
  conf,
});
const mark = (id: string, image = 'reference'): ExampleMark => ({
  id,
  rect: [0, 0, 0.2, 0.2],
  label: 'enemy',
  enabled: false,
  color: '#fff',
  image,
  width: 100,
  height: 100,
  // 去重只和训练标注比：参考样本不能吞掉同图的训练框。
  sample: false,
});
function renderMarking() {
  return renderHook(() =>
    useYoloMarking({
      deviceId: 'device',
      open: false,
      label: 'enemy',
      markLabel: 'enemy',
      snapshot: null,
      running: false,
      setRunning: vi.fn(),
      setRoi: vi.fn(),
      setFrameNote: vi.fn(),
      setPreview: vi.fn(),
      setLocalError: vi.fn(),
      previewIdRef: { current: 'preview' },
      conf: 0.2,
      iou: 0.5,
      imgsz: 640,
      tile: false,
      tileSize: 640,
      roi: null,
      displayW: 100,
      displayH: 100,
    }),
  );
}

describe('marking frame adoption', () => {
  it('adopts a batch in order with per-frame limits, confidence filtering, IDs, colors and source metadata', () => {
    const { result } = renderMarking();
    act(() => {
      result.current.adoptFrames(
        [
          { frame: { ...frame(0), imageUrl: '' }, dets: [det()] },
          { frame: frame(10), dets: [det('low', 0, 0.1), det(), det(), det('friend')] },
          { frame: frame(20), dets: [det(), det('friend'), det('third')] },
        ],
        { minConf: 0.5, max: 2 },
      );
    });
    expect(
      result.current.marks.map(({ id, label, color, frameIndex }) => ({ id, label, color, frameIndex })),
    ).toEqual([
      { id: 'm1', label: 'enemy', color: MARK_COLORS[0], frameIndex: 10 },
      { id: 'm2', label: 'friend', color: MARK_COLORS[1], frameIndex: 10 },
      { id: 'm3', label: 'enemy', color: MARK_COLORS[0], frameIndex: 20 },
      { id: 'm4', label: 'friend', color: MARK_COLORS[1], frameIndex: 20 },
    ]);
    expect(result.current.marks[0]).toMatchObject({
      enabled: true,
      image: 'frame-10',
      recordingId: 'recording',
      rect: [0, 0, 0.2, 0.2],
      width: 100,
      height: 100,
    });
    expect(result.current.markSeq.current).toBe(4);
    expect(result.current.refsDirtyRef.current).toBe(true);
  });

  it('deduplicates within exact frame, preserving identical images on different recording frames', () => {
    const { result } = renderMarking();
    act(() =>
      result.current.restoreMarks([{ ...mark('m9', 'frame-10'), recordingId: 'recording', frameIndex: 10 }]),
    );
    act(() => {
      result.current.adoptFrames([
        { frame: frame(10), dets: [det(), det('enemy', 1), det('friend')] },
        { frame: { ...frame(20), imageUrl: 'frame-10' }, dets: [det('friend')] },
        { frame: frame(30), dets: [det()] },
      ]);
    });
    expect(result.current.marks.map(({ id, image, label }) => [id, image, label])).toEqual([
      ['m9', 'frame-10', 'enemy'],
      ['m10', 'frame-10', 'friend'],
      ['m11', 'frame-10', 'friend'],
      ['m12', 'frame-30', 'enemy'],
    ]);
  });

  it('keeps rounded equality distinct from IoU dedup and rejects tiny boxes', () => {
    const { result } = renderMarking();
    act(() => {
      result.current.adoptFrames(
        [
          {
            frame: frame(10),
            dets: [det(), det('enemy', 0.4), det('enemy', 1), { ...det(), bbox: [0, 0, 0.1, 20] }],
          },
          { frame: frame(10), dets: [det('enemy', 1)] },
        ],
        { rounded: true },
      );
    });
    expect(result.current.marks).toHaveLength(2);
    act(() => {
      result.current.adoptDets([det('enemy', 2)], frame(10));
    });
    expect(result.current.marks).toHaveLength(2);
    act(() => {
      result.current.adoptDets([det('other')], frame(10));
    });
    expect(result.current.marks.at(-1)?.id).toBe('m3');
  });

  it('restores the maximum numeric mark ID and marks references dirty without changing restored marks', () => {
    const { result } = renderMarking();
    const restored = [mark('m12'), mark('m3'), mark('custom'), mark('m999-extra')];
    result.current.refsDirtyRef.current = false;
    act(() => result.current.restoreMarks(restored));
    expect(result.current.marks.map(({ id, rect }) => ({ id, rect }))).toEqual(
      restored.map(({ id, rect }) => ({ id, rect })),
    );
    expect(result.current.markSeq.current).toBe(12);
    expect(result.current.refsDirtyRef.current).toBe(true);
    act(() => {
      result.current.adoptDets([det()], frame(10));
    });
    expect(result.current.marks.at(-1)?.id).toBe('m13');
    act(() => result.current.restoreMarks([]));
    expect(result.current.markSeq.current).toBe(0);
    expect(result.current.marks).toEqual([]);
  });

  it('does not compare candidate rects with marks belonging to other images or labels', () => {
    const { result } = renderMarking();
    const unrelated = vi.fn(() => [0, 0, 0.2, 0.2] as const);
    const existing = Array.from({ length: 200 }, (_, index) => ({
      ...mark(`m${index + 1}`, `other-${index}`),
      get rect() {
        return unrelated();
      },
    }));
    act(() => result.current.restoreMarks(existing));
    act(() => {
      result.current.adoptFrames([{ frame: frame(10), dets: [det(), det('friend')] }]);
    });
    // Other images are excluded before rect indexing or candidate comparisons.
    expect(unrelated).not.toHaveBeenCalled();
    expect(result.current.marks).toHaveLength(202);
  });
});
