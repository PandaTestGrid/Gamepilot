import { describe, expect, it } from 'vitest';

import type { DatasetBox } from '@/lib/rpc';

import {
  MATCH_IOU,
  buildRow,
  detRect,
  matchDetections,
  rectIou,
  summarize,
  type VerifyRow,
} from './model-verification';

const box = (label: string, rect: readonly [number, number, number, number]): DatasetBox => ({ label, rect });
const det = (label: string, conf: number, bbox: readonly [number, number, number, number]) => ({
  class: label,
  conf,
  bbox,
});

describe('rectIou', () => {
  it('相同框是 1，不相交是 0，部分重叠按面积算', () => {
    expect(rectIou([0, 0, 0.5, 0.5], [0, 0, 0.5, 0.5])).toBeCloseTo(1);
    expect(rectIou([0, 0, 0.2, 0.2], [0.5, 0.5, 0.2, 0.2])).toBe(0);
    // 两个 0.2×0.2 的框错开 0.1：交集 0.01，并集 0.04+0.04-0.01 = 0.07
    expect(rectIou([0, 0, 0.2, 0.2], [0.1, 0.1, 0.2, 0.2])).toBeCloseTo(0.01 / 0.07, 5);
  });

  it('退化框（宽高为 0）不会除零', () => {
    expect(rectIou([0, 0, 0, 0], [0, 0, 0.5, 0.5])).toBe(0);
  });
});

describe('detRect', () => {
  it('把像素 bbox 归一化', () => {
    expect(detRect(det('a', 0.9, [0, 0, 50, 25]), 100, 50)).toEqual([0, 0, 0.5, 0.5]);
  });

  it('宽高为 0 时按 1 处理，不产出 Infinity', () => {
    expect(detRect(det('a', 0.9, [0, 0, 10, 10]), 0, 0)).toEqual([0, 0, 10, 10]);
  });
});

describe('matchDetections', () => {
  const width = 100;
  const height = 100;

  it('同类别 + IoU≥0.5 算命中，并按置信度优先分配', () => {
    const gt = [box('敌人', [0, 0, 0.5, 0.5]), box('敌人', [0.5, 0.5, 0.4, 0.4])];
    const dets = [
      det('敌人', 0.6, [0, 0, 50, 50]),
      det('敌人', 0.9, [1, 1, 51, 51]),
      det('敌人', 0.8, [50, 50, 90, 90]),
    ];
    const result = matchDetections(gt, dets, width, height);
    // 0.9 的框先占第 1 个标注；0.8 的框占第 2 个；0.6 的框没剩标注 → 误检
    expect(result.hits.map((hit) => hit.detIndex).sort()).toEqual([1, 2]);
    expect(result.missed).toEqual([]);
    expect(result.falsePositives).toEqual([0]);
  });

  it('类别不同不算命中（同一位置也不行）', () => {
    const result = matchDetections(
      [box('敌人', [0, 0, 0.5, 0.5])],
      [det('宝箱', 0.99, [0, 0, 50, 50])],
      width,
      height,
    );
    expect(result.hits).toHaveLength(0);
    expect(result.missed).toEqual([0]);
    expect(result.falsePositives).toEqual([0]);
  });

  it('IoU 低于阈值算漏检 + 误检', () => {
    const result = matchDetections(
      [box('敌人', [0, 0, 0.5, 0.5])],
      [det('敌人', 0.9, [40, 40, 90, 90])],
      width,
      height,
    );
    expect(result.hits).toHaveLength(0);
    expect(rectIou([0, 0, 0.5, 0.5], [0.4, 0.4, 0.5, 0.5])).toBeLessThan(MATCH_IOU);
  });

  it('一个标注只能被一个预测框命中', () => {
    const result = matchDetections(
      [box('敌人', [0, 0, 0.5, 0.5])],
      [det('敌人', 0.9, [0, 0, 50, 50]), det('敌人', 0.7, [0, 0, 50, 50])],
      width,
      height,
    );
    expect(result.hits).toHaveLength(1);
    expect(result.falsePositives).toEqual([1]);
  });
});

describe('summarize', () => {
  it('汇总召回 / 准确 / 平均置信度，没有预测时返回 0 而不是 NaN', () => {
    const rows: VerifyRow[] = [
      buildRow(
        { id: 'a', image: '', width: 100, height: 100, groundTruth: [box('敌人', [0, 0, 0.5, 0.5])] },
        [det('敌人', 0.8, [0, 0, 50, 50]), det('敌人', 0.4, [60, 60, 90, 90])],
      ),
      buildRow(
        { id: 'b', image: '', width: 100, height: 100, groundTruth: [box('敌人', [0, 0, 0.5, 0.5])] },
        [],
      ),
    ];
    const summary = summarize(rows);
    expect(summary).toMatchObject({
      images: 2,
      groundTruth: 2,
      predictions: 2,
      matched: 1,
      precision: 0.5,
      recall: 0.5,
    });
    expect(summary.meanConfidence).toBeCloseTo(0.6);

    expect(summarize([])).toMatchObject({ precision: 0, recall: 0, meanConfidence: 0 });
  });
});
