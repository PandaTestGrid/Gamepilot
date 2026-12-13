import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import type { VisionAnnotationChatMessage } from '@/lib/ai/vision-annotation';
import type { YoloPreviewDet } from '@/lib/rpc';
import { messageOf } from '@/lib/errors';
import type { ReviewFrame } from './annotation-project';
import type { Snapshot } from './types';

/** 单帧标注结果：视觉模型可以返回追问，本地检测器只返回框。 */
export interface VisionBatchFrameResult {
  readonly detections: readonly YoloPreviewDet[];
  readonly needsClarification?: boolean;
  readonly reply?: string;
}

/**
 * 逐帧并发标注：每帧一个独立请求（不带跨帧对话历史），保持 N 个在飞。
 * 结果按帧号回填，到达顺序无关；停止时一起中止，失败帧可以单独重试。
 * 服务端返回 429 时自动减半并发、退避后重试该帧；连续成功后逐步恢复。
 */
export interface VisionBatchOptions {
  readonly concurrency: number;
  readonly loadFrame: (index: number) => Promise<Snapshot | null>;
  /** 一帧的实际标注请求：视觉模型 / 本地 YOLOE 都从这里注入。 */
  readonly annotateFrame: (
    frame: Snapshot,
    task: string,
    signal: AbortSignal,
  ) => Promise<VisionBatchFrameResult>;
  readonly onFrame: (frame: ReviewFrame) => void;
  /** 结果是否直接采纳（false 时只是候选，等人工确认）：只影响结束语措辞。 */
  readonly adopts?: boolean;
  readonly onMessage: (message: VisionAnnotationChatMessage) => void;
}

export const MIN_CONCURRENCY = 1;
export const MAX_CONCURRENCY = 16;
/** 单帧因限流重试的最大次数（不含首次）。 */
const MAX_RATE_LIMIT_RETRIES = 3;
/** 连续成功多少帧后并发 +1（慢启动恢复）。 */
const GROW_AFTER_SUCCESSES = 5;

interface BatchStats {
  total: number;
  done: number;
  failed: number;
  skipped: number;
  adopted: number;
  throttled: number;
}

const EMPTY_STATS: BatchStats = {
  total: 0,
  done: 0,
  failed: 0,
  skipped: 0,
  adopted: 0,
  throttled: 0,
};

export function clampConcurrency(value: number): number {
  const rounded = Math.round(Number.isFinite(value) ? value : MIN_CONCURRENCY);
  return Math.max(MIN_CONCURRENCY, Math.min(MAX_CONCURRENCY, rounded || MIN_CONCURRENCY));
}

function isRateLimited(message: string): boolean {
  return /(\b429\b|rate.?limit|too many requests|限流|请求过多|请求过于频繁)/i.test(message);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export function useVisionBatch(options: VisionBatchOptions) {
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [failed, setFailed] = useState<readonly number[]>([]);
  const [limit, setLimit] = useState(MIN_CONCURRENCY);
  const latest = useRef(options);
  useLayoutEffect(() => {
    latest.current = options;
  });
  const controller = useRef<AbortController | null>(null);
  const generation = useRef(0);
  const instruction = useRef('');
  const stats = useRef<BatchStats>(EMPTY_STATS);
  const failedFrames = useRef<number[]>([]);

  const stop = useCallback((): void => {
    if (!controller.current) {
      setBusy(false);
      setProgress('');
      return;
    }
    generation.current += 1;
    controller.current.abort();
    controller.current = null;
    setBusy(false);
    setProgress('');
    const snapshot = stats.current;
    if (snapshot.total > 0) {
      const count = latest.current.adopts === false ? '候选' : '采纳';
      latest.current.onMessage({
        role: 'assistant',
        content: `已停止：已标注 ${snapshot.done}/${snapshot.total} 帧${
          snapshot.adopted > 0 ? `，${count} ${snapshot.adopted} 个框` : ''
        }${snapshot.failed > 0 ? `；失败 ${snapshot.failed} 帧` : ''}`,
        auto: true,
      });
    }
  }, []);

  const start = useCallback(async (indices: readonly number[], task: string): Promise<void> => {
    if (controller.current || !indices.length) return;
    const trimmed = task.trim();
    if (!trimmed) return;
    const request = new AbortController();
    controller.current = request;
    const token = ++generation.current;
    instruction.current = trimmed;
    setBusy(true);
    setError(null);
    setFailed([]);
    failedFrames.current = [];
    const queue = [...indices];
    const total = queue.length;
    const requested = Math.min(clampConcurrency(latest.current.concurrency), total);
    let activeLimit = requested;
    setLimit(activeLimit);
    let successStreak = 0;
    const nextStats: BatchStats = { ...EMPTY_STATS, total };
    stats.current = nextStats;
    let cursor = 0;
    const failures: string[] = [];
    const failedList: number[] = [];
    let skippedReply = '';
    const report = (): void => {
      setProgress(
        `已标 ${nextStats.done}/${total}${nextStats.failed > 0 ? ` · 失败 ${nextStats.failed}` : ''}${
          nextStats.skipped > 0 ? ` · 待确认 ${nextStats.skipped}` : ''
        }${activeLimit < requested ? ` · 并发 ${activeLimit}` : ''}`,
      );
    };
    report();
    const aborted = (): boolean => request.signal.aborted || token !== generation.current;
    const throttle = (): void => {
      nextStats.throttled += 1;
      successStreak = 0;
      activeLimit = Math.max(MIN_CONCURRENCY, Math.floor(activeLimit / 2));
      setLimit(activeLimit);
      report();
    };
    const grow = (): void => {
      successStreak += 1;
      if (successStreak < GROW_AFTER_SUCCESSES || activeLimit >= requested) return;
      successStreak = 0;
      activeLimit += 1;
      setLimit(activeLimit);
      report();
    };
    const runFrame = async (index: number): Promise<void> => {
      for (let attempt = 0; attempt <= MAX_RATE_LIMIT_RETRIES; attempt += 1) {
        if (aborted()) return;
        try {
          const frame = await latest.current.loadFrame(index);
          if (aborted()) return;
          if (!frame || frame.frameIndex !== index) throw new Error(`第 ${index} 帧读取失败`);
          const result = await latest.current.annotateFrame(frame, trimmed, request.signal);
          if (aborted()) return;
          if (result.needsClarification) {
            nextStats.skipped += 1;
            if (!skippedReply && result.reply) skippedReply = result.reply;
          } else {
            latest.current.onFrame({
              targetId: crypto.randomUUID(),
              image: frame.url,
              width: frame.width,
              height: frame.height,
              dets: [...result.detections],
              ...(frame.recordingId !== undefined ? { recordingId: frame.recordingId } : {}),
              index,
            });
            nextStats.done += 1;
            nextStats.adopted += result.detections.length;
          }
          grow();
          report();
          return;
        } catch (caught) {
          if (aborted()) return;
          const text = messageOf(caught);
          // 限流：降并发 + 退避后重试同一帧，不把它记成失败。
          if (isRateLimited(text) && attempt < MAX_RATE_LIMIT_RETRIES) {
            throttle();
            await sleep(300 * (attempt + 1));
            continue;
          }
          nextStats.failed += 1;
          failedList.push(index);
          if (!failures.includes(text)) failures.push(text);
          // 模型没配置时后面每一帧都会同样失败：停掉整批，别空转。
          if (text.includes('尚未配置 AI 模型')) request.abort();
          report();
          return;
        }
      }
    };
    // 调度器：并发上限会随 429 动态变化，所以按“在飞数量”补位，而不是预先起固定 worker。
    const running = new Set<Promise<void>>();
    while (!aborted()) {
      while (cursor < total && running.size < activeLimit && !aborted()) {
        const index = queue[cursor++];
        if (index === undefined) break;
        const job = runFrame(index);
        running.add(job);
        void job.finally(() => {
          running.delete(job);
        });
      }
      if (running.size === 0) break;
      await Promise.race(running);
    }
    await Promise.allSettled([...running]);
    if (token !== generation.current) return;
    controller.current = null;
    setBusy(false);
    setProgress('');
    failedFrames.current = failedList;
    setFailed(failedList);
    if (nextStats.failed > 0) setError(`${nextStats.failed} 帧标注失败：${failures[0] ?? '未知错误'}`);
    const parts = [
      `已标注 ${nextStats.done}/${total} 帧，${latest.current.adopts === false ? '候选' : '采纳'} ${nextStats.adopted} 个框`,
    ];
    if (nextStats.skipped > 0) {
      parts.push(`跳过 ${nextStats.skipped} 帧（AI 需要确认${skippedReply ? `：${skippedReply}` : ''}）`);
    }
    if (nextStats.throttled > 0) {
      parts.push(`遇到限流 ${nextStats.throttled} 次，并发 ${requested}→${activeLimit}`);
    }
    if (nextStats.failed > 0) parts.push(`失败 ${nextStats.failed} 帧`);
    latest.current.onMessage({ role: 'assistant', content: parts.join('；'), auto: true });
  }, []);

  const retry = useCallback(async (): Promise<void> => {
    const list = failedFrames.current;
    if (!list.length || controller.current) return;
    failedFrames.current = [];
    setFailed([]);
    await start(list, instruction.current);
  }, [start]);

  useEffect(
    () => () => {
      generation.current += 1;
      controller.current?.abort();
      controller.current = null;
    },
    [],
  );

  return { busy, progress, error, failed, limit, start, stop, retry };
}
