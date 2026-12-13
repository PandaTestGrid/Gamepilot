import { describe, expect, it } from 'vitest';
import { annotationPayload, annotationSnapshot, trainingPayload } from '@/lib/annotation-snapshot';

it('captures only current enabled annotations, pools images and copies geometry', () => {
  const rect: [number, number, number, number] = [0.1, 0.2, 0.3, 0.4];
  const mark = { sample: false, enabled: true, image: 'new-image', label: ' 新类别 ', rect, width: 100, height: 100 };
  const result = annotationSnapshot([mark, { ...mark, label: '另一类' }, { ...mark, sample: true, image: 'sample' }, { ...mark, sample: undefined }, { ...mark, enabled: false, image: 'disabled' }]);
  expect(result.images).toEqual(['new-image']);
  expect(result.annotations.map((x) => x.label)).toEqual(['新类别', '另一类']);
  expect(result.annotations.map((x) => x.imageId)).toEqual([0, 0]);
  rect[0] = 0.9;
  expect(result.annotations[0]!.rect[0]).toBe(0.1);
});
it('preserves distinct recording frames and reloaded saved image IDs with identical pixels', () => {
  const mark = { sample: false, enabled: true, image: 'same-image', label: '狗', rect: [0, 0, .5, .5] as const, width: 100, height: 100 };
  const live = annotationSnapshot([{ ...mark, recordingId: 'take', frameIndex: 0 }, { ...mark, recordingId: 'take', frameIndex: 1 }, { ...mark, recordingId: 'take', frameIndex: 1 }]);
  expect(live.images).toEqual(['same-image', 'same-image']);
  expect(live.annotations.map((item) => item.imageId)).toEqual([0, 1, 1]);
  const saved = annotationSnapshot([{ ...mark, imageSourceId: 'saved:0' }, { ...mark, imageSourceId: 'saved:1' }]);
  expect(saved.images).toHaveLength(2);
  expect(saved.annotations.map((item) => item.imageId)).toEqual([0, 1]);
});
it('empty selection remains an explicit empty snapshot, never undefined', () => {
  expect(annotationSnapshot([])).toEqual({ images: [], annotations: [] });
});

it('records which recording frame each pooled image came from', () => {
  const mark = { sample: false, enabled: true, image: 'same-image', label: '狗', rect: [0, 0, 0.5, 0.5] as const, width: 100, height: 100 };
  const payload = annotationPayload([
    { ...mark, recordingId: 'take', frameIndex: 7 },
    { ...mark, recordingId: 'take', frameIndex: 7, label: '另一类' },
    { ...mark, imageSourceId: 'saved:0' },
  ]);
  // 两帧录像 + 一张普通图片：来源一一对应，图片帧是 null
  expect(payload.imageSources).toEqual([{ recordingId: 'take', frameIndex: 7 }, null]);
  expect(payload.annotationSnapshot.images).toHaveLength(2);
  // 训练快照本身不带 sources（不进训练契约）
  expect(annotationSnapshot([{ ...mark, recordingId: 'take', frameIndex: 7 }])).toEqual({
    images: ['same-image'],
    annotations: [{ imageId: 0, label: '狗', rect: [0, 0, 0.5, 0.5], width: 100, height: 100 }],
  });
  expect(annotationPayload([]).imageSources).toEqual([]);
});

describe('trainingPayload', () => {
  const mark = { sample: false, enabled: true, image: 'img', label: 'A', rect: [0, 0, 0.5, 0.5] as const, width: 100, height: 100 };

  it('imageSources 与 images 等长并一一对应（C4），同一录像帧共用一项', () => {
    const payload = trainingPayload([
      { ...mark, recordingId: 'rec-1', frameIndex: 3 },
      { ...mark, recordingId: 'rec-1', frameIndex: 3, label: 'K' },
      { ...mark, recordingId: 'rec-2', frameIndex: 0 },
      { ...mark, imageSourceId: 'saved:0' },
    ]);
    expect(payload.annotationSnapshot.images).toHaveLength(3);
    expect(payload.imageSources).toEqual([
      { recordingId: 'rec-1', frameIndex: 3 },
      { recordingId: 'rec-2', frameIndex: 0 },
      null,
    ]);
    expect(payload.imageSources).toHaveLength(payload.annotationSnapshot.images.length);
    // 快照本身不带来源键
    expect(Object.keys(payload.annotationSnapshot).sort()).toEqual(['annotations', 'images']);
  });

  it('不合法的来源（空 id、负数或小数帧号）变成 null，不让引擎整体拒绝请求', () => {
    const payload = trainingPayload([
      { ...mark, recordingId: '', frameIndex: 1 },
      { ...mark, recordingId: 'r', frameIndex: -1 },
      { ...mark, recordingId: 'r', frameIndex: 1.5 },
      { ...mark, recordingId: 'r', frameIndex: 2 },
    ]);
    expect(payload.imageSources).toEqual([null, null, null, { recordingId: 'r', frameIndex: 2 }]);
  });

  it('空选择：显式空快照 + 空来源', () => {
    expect(trainingPayload([])).toEqual({ annotationSnapshot: { images: [], annotations: [] }, imageSources: [] });
  });

  it('annotationSnapshot() 旧签名不变', () => {
    expect(annotationSnapshot([{ ...mark, recordingId: 'r', frameIndex: 0 }])).toEqual(
      trainingPayload([{ ...mark, recordingId: 'r', frameIndex: 0 }]).annotationSnapshot,
    );
  });
});