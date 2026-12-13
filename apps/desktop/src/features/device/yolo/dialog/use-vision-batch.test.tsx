import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { VisionAnnotationChatMessage } from '@/lib/ai/vision-annotation';
import type { ReviewFrame } from './annotation-project';
import { clampConcurrency, useVisionBatch, type VisionBatchFrameResult } from './use-vision-batch';
import type { Snapshot } from './types';

const snap = (index: number): Snapshot => ({
  url: `data:image/jpeg;base64,${index}`,
  width: 100,
  height: 80,
  recordingId: 'rec',
  frameIndex: index,
});
const det = (label: string) => ({ class: label, conf: 0.9, bbox: [10, 10, 40, 40] as [number, number, number, number] });

function setup(concurrency = 3) {
  const onFrame = vi.fn<(frame: ReviewFrame) => void>();
  const onMessage = vi.fn<(message: VisionAnnotationChatMessage) => void>();
  const loadFrame = vi.fn((index: number) => Promise.resolve(snap(index)));
  const annotateFrame = vi.fn<
    (frame: Snapshot, task: string, signal: AbortSignal) => Promise<VisionBatchFrameResult>
  >();
  const hook = renderHook(() =>
    useVisionBatch({
      concurrency,
      loadFrame,
      annotateFrame,
      onFrame,
      onMessage,
    }),
  );
  return { ...hook, annotateFrame, onFrame, onMessage, loadFrame };
}

const frameIndexOf = (frame: Snapshot): number => Number(frame.url.split(',')[1]);

beforeEach(() => {
  vi.clearAllMocks();
});

it('保持并发上限逐帧请求，结果乱序回来按帧采纳且不互相等待', async () => {
  let active = 0;
  let peak = 0;
  const { result, annotateFrame, onFrame, onMessage } = setup(2);
  annotateFrame.mockImplementation(async (frame, task) => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((resolve) => window.setTimeout(resolve, 5));
    active -= 1;
    return { detections: [det('敌人')], reply: `帧 ${frameIndexOf(frame)} ${task}` };
  });
  await act(async () => {
    await result.current.start([1, 2, 3, 4, 5], '标出敌人');
  });
  expect(peak).toBe(2);
  expect(annotateFrame).toHaveBeenCalledTimes(5);
  for (const call of annotateFrame.mock.calls) {
    expect(call[1]).toBe('标出敌人');
    expect(call[2].aborted).toBe(false);
  }
  expect(onFrame).toHaveBeenCalledTimes(5);
  expect(onFrame.mock.calls.map((call) => Number(call[0].index)).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5]);
  expect(result.current.busy).toBe(false);
  expect(result.current.progress).toBe('');
  expect(onMessage.mock.lastCall?.[0]?.content).toContain('已标注 5/5 帧');
});

it('停止中止在飞请求，晚到的结果不再采纳并记录已停止', async () => {
  let resolveRequest!: (value: VisionBatchFrameResult) => void;
  const { result, annotateFrame, onFrame, onMessage } = setup(2);
  annotateFrame.mockImplementation(
    (_frame, _task, signal) =>
      new Promise((resolve, reject) => {
        resolveRequest = resolve;
        signal.addEventListener('abort', () => reject(new DOMException('取消', 'AbortError')));
      }),
  );
  let work!: Promise<void>;
  act(() => {
    work = result.current.start([1, 2], '标出敌人');
  });
  await waitFor(() => expect(annotateFrame).toHaveBeenCalledTimes(2));
  act(() => result.current.stop());
  expect(result.current.busy).toBe(false);
  await act(async () => {
    resolveRequest({ detections: [] });
    await work;
  });
  expect(onFrame).not.toHaveBeenCalled();
  expect(onMessage.mock.lastCall?.[0]?.content).toContain('已停止');
});

it('失败帧计数并可在结束后只重试失败帧', async () => {
  let failedOnce = false;
  const { result, annotateFrame, onFrame, onMessage } = setup(2);
  annotateFrame.mockImplementation((frame) => {
    const index = frameIndexOf(frame);
    if (index === 2 && !failedOnce) {
      failedOnce = true;
      return Promise.reject(new Error('模型超时'));
    }
    return Promise.resolve({ detections: [det('敌人')] });
  });
  await act(async () => {
    await result.current.start([1, 2, 3], '标出敌人');
  });
  expect(result.current.failed).toEqual([2]);
  expect(result.current.error).toContain('1 帧标注失败');
  expect(onFrame).toHaveBeenCalledTimes(2);
  expect(onMessage.mock.lastCall?.[0]?.content).toContain('失败 1 帧');
  await act(async () => {
    await result.current.retry();
  });
  expect(result.current.error).toBeNull();
  expect(result.current.failed).toEqual([]);
  expect(onFrame).toHaveBeenCalledTimes(3);
  expect(onFrame.mock.calls.map((call) => Number(call[0].index))).toContain(2);
});

it('AI 需要确认的帧不采纳，计入跳过并在总结里提示', async () => {
  const { result, annotateFrame, onFrame, onMessage } = setup(2);
  annotateFrame.mockResolvedValue({
    detections: [],
    needsClarification: true,
    reply: '请确认远处的人是否要标',
  });
  await act(async () => {
    await result.current.start([1, 2], '标出敌人');
  });
  expect(onFrame).not.toHaveBeenCalled();
  expect(result.current.error).toBeNull();
  expect(onMessage.mock.lastCall?.[0]?.content).toMatch(/跳过 2 帧.*请确认远处的人是否要标/);
});

it('遇到 429 自动减半并发、退避后重试该帧，不记失败', async () => {
  const attempts = new Map<number, number>();
  const { result, annotateFrame, onFrame, onMessage } = setup(4);
  annotateFrame.mockImplementation((frame) => {
    const index = frameIndexOf(frame);
    const attempt = (attempts.get(index) ?? 0) + 1;
    attempts.set(index, attempt);
    if (attempt === 1) return Promise.reject(new Error('AI 服务返回 429：rate limit exceeded'));
    return Promise.resolve({ detections: [det('敌人')] });
  });
  await act(async () => {
    await result.current.start([1, 2, 3, 4, 5, 6], '标出敌人');
  });
  expect(result.current.error).toBeNull();
  expect(result.current.limit).toBeLessThan(4);
  expect(onFrame).toHaveBeenCalledTimes(6);
  expect(onMessage.mock.lastCall?.[0]?.content).toContain('限流');
});

it('并发输入上限 16、下限 1', () => {
  expect(clampConcurrency(0)).toBe(1);
  expect(clampConcurrency(100)).toBe(16);
  expect(clampConcurrency(Number.NaN)).toBe(1);
});
it('模型未配置时整批快速停止，避免逐帧空转', async () => {
  const { result, annotateFrame, onMessage } = setup(2);
  annotateFrame.mockRejectedValue(new Error('尚未配置 AI 模型，请在「设置 → AI 模型」中添加模型'));
  await act(async () => {
    await result.current.start([1, 2, 3, 4, 5], '标出敌人');
  });
  expect(annotateFrame.mock.calls.length).toBeLessThan(5);
  expect(result.current.error).toContain('尚未配置 AI 模型');
  expect(onMessage.mock.lastCall?.[0]?.content).toContain('失败');
});
