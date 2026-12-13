/**
 * 帧与缩略图的独立缓存（外部 store，不进入弹窗顶层 React state）。
 *
 * 为什么要单独成模块：
 * - 录像帧是高频、大体积资源（整帧 base64 约 0.4–0.5MB，缩略图约 5–10KB）。之前把缩略图
 *   放进 `useYoloDialog` 顶层 state，每 16ms 一批到达都会让整棵编辑器（舞台 + 右栏 + 时间轴）
 *   重新渲染；40 帧加载下来主线程几乎没有空档，按钮点击被排队/丢弃。
 * - 时间轴真正需要的只是“某个 key 的缩略图好了没有”，所以这里用外部 store +
 *   `useSyncExternalStore`，只驱动订阅者（时间轴）重渲染。
 *
 * 行为约定：
 * - 取帧与取缩略图各自 LRU；同一 key 并发只发一次请求（合并）。
 * - 缩略图优先走引擎 `recording.thumbAt`（真降采样）；旧引擎没有该 RPC 时回退到整帧，
 *   再用 `createImageBitmap` 在客户端降采样（环境不支持时退回整帧 URL，保持旧行为）。
 * - 会话切换（清空/重开弹窗）用 epoch 让迟到响应失效，绝不写回新会话。
 * - 活跃缓冲（还没有 recordingId 的实时帧）没有缩略图 RPC，走整帧 → 客户端降采样。
 */
import { useSyncExternalStore } from 'react';

import type { FrameAtPayload, RecordingThumbPayload } from '@/lib/rpc';
import { FRAME_CACHE_LIMIT, type CachedFrame } from './types';

/** 时间轴缩略图缓存上限（张）：超出后淘汰最久未用的。 */
export const THUMB_CACHE_LIMIT = 160;
/** 缩略图长边像素。时间轴格子只有 76×50，160 已经足够清晰。 */
export const THUMB_EDGE = 160;
/** 缩略图同时最多几个请求在飞（本地帧读取很快，2 已经足够且不打爆引擎线程池）。 */
export const THUMB_CONCURRENCY = 2;
const THUMB_QUALITY = 0.72;

/** 取帧/取缩略图的实际传输实现（可注入，测试里替换）。 */
export interface FrameMediaFetcher {
  readonly frame: (index: number, recordingId?: string) => Promise<FrameAtPayload>;
  /** 引擎不支持 `recording.thumbAt` 时可以缺省。 */
  readonly thumb?: (index: number, recordingId: string) => Promise<RecordingThumbPayload>;
}

/** 时间轴只需要这一小组能力（测试里可以手写实现）。 */
export interface FrameMediaSource {
  readonly getThumb: (key: string) => string | undefined;
  readonly requestThumb: (index: number, recordingId?: string) => void;
  readonly subscribe: (listener: () => void) => () => void;
  readonly getVersion: () => number;
  readonly indexForImage: (image: string) => number | null;
}

/** 没有缩略图来源时的空实现（时间轴仍可浏览/选帧，只是格子留空）。 */
export const EMPTY_FRAME_MEDIA: FrameMediaSource = {
  getThumb: () => undefined,
  requestThumb: () => undefined,
  subscribe: () => () => undefined,
  getVersion: () => 0,
  indexForImage: () => null,
};

export function frameMediaKey(index: number, recordingId?: string): string {
  return `${recordingId ?? 'buffer'}:${index}`;
}

interface ThumbTask {
  readonly key: string;
  readonly index: number;
  readonly recordingId?: string;
}

function touch<V>(map: Map<string, V>, key: string, value: V, limit: number): void {
  if (limit <= 0) return;
  map.delete(key);
  map.set(key, value);
  while (map.size > limit) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

/** 环境没有 `createImageBitmap`/canvas（jsdom、极老 WebView）时返回 null。 */
async function downscaleImage(url: string, edge: number): Promise<string | null> {
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') return null;
  try {
    const blob = await (await fetch(url)).blob();
    const bitmap = await createImageBitmap(blob);
    const scale = edge / Math.max(bitmap.width, bitmap.height, 1);
    if (scale >= 1) {
      bitmap.close();
      return null;
    }
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) {
      bitmap.close();
      return null;
    }
    context.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();
    return canvas.toDataURL('image/jpeg', THUMB_QUALITY);
  } catch {
    return null;
  }
}

export class FrameMediaStore implements FrameMediaSource {
  private readonly fetcher: FrameMediaFetcher;
  private readonly frameLimit: number;
  private readonly thumbLimit: number;
  private readonly thumbConcurrency: number;
  private readonly thumbEdge: number;

  private frames = new Map<string, CachedFrame>();
  private frameRequests = new Map<string, Promise<CachedFrame | null>>();
  private thumbs = new Map<string, string>();
  private thumbQueue: ThumbTask[] = [];
  private thumbPending = new Set<string>();
  private thumbActive = 0;
  private imageIndex = new Map<string, number | null>();

  private version = 0;
  private listeners = new Set<() => void>();
  private notifyScheduled = false;
  private epoch = 0;

  constructor(
    fetcher: FrameMediaFetcher,
    options: {
      readonly frameLimit?: number;
      readonly thumbLimit?: number;
      readonly thumbConcurrency?: number;
      readonly thumbEdge?: number;
    } = {},
  ) {
    this.fetcher = fetcher;
    this.frameLimit = options.frameLimit ?? FRAME_CACHE_LIMIT;
    this.thumbLimit = options.thumbLimit ?? THUMB_CACHE_LIMIT;
    this.thumbConcurrency = options.thumbConcurrency ?? THUMB_CONCURRENCY;
    this.thumbEdge = options.thumbEdge ?? THUMB_EDGE;
  }

  /* ------------------------------- 订阅/版本 ------------------------------- */

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly getVersion = (): number => this.version;

  private scheduleNotify(): void {
    if (this.notifyScheduled) return;
    this.notifyScheduled = true;
    queueMicrotask(() => {
      this.notifyScheduled = false;
      this.version += 1;
      for (const listener of this.listeners) listener();
    });
  }

  /* --------------------------------- 整帧 --------------------------------- */

  getFrame(index: number, recordingId?: string): CachedFrame | undefined {
    return this.frames.get(frameMediaKey(index, recordingId));
  }

  /** 取一帧（带缓存与并发合并）。取不到返回 null —— 调用方决定回退策略。 */
  fetchFrame(index: number, recordingId?: string): Promise<CachedFrame | null> {
    const key = frameMediaKey(index, recordingId);
    const cached = this.frames.get(key);
    if (cached) {
      touch(this.frames, key, cached, this.frameLimit);
      return Promise.resolve(cached);
    }
    const inflight = this.frameRequests.get(key);
    if (inflight) return inflight;
    const epoch = this.epoch;
    const request = (async (): Promise<CachedFrame | null> => {
      try {
        const payload = await this.fetcher.frame(index, recordingId);
        if (epoch !== this.epoch) return null;
        const frame: CachedFrame = {
          url: `data:image/jpeg;base64,${payload.jpeg}`,
          index: payload.index,
          width: payload.width,
          height: payload.height,
        };
        // 缓冲帧可能已被挤掉：绝不把 nearest 返回的别帧缓存成请求帧。
        if (frame.index === index) this.rememberFrame(key, frame);
        else if (!recordingId) this.rememberFrame(frameMediaKey(frame.index), frame);
        return frame;
      } catch {
        return null;
      }
    })();
    this.frameRequests.set(key, request);
    void request.finally(() => {
      if (this.frameRequests.get(key) === request) this.frameRequests.delete(key);
    });
    return request;
  }

  private rememberFrame(key: string, frame: CachedFrame): void {
    touch(this.frames, key, frame, this.frameLimit);
    // 老标注（没有 recordingId/frameIndex）需要“这张图属于哪一帧”的线索：
    // 同一张图出现在两帧时就标成歧义（null），宁可不错配。
    const known = this.imageIndex.get(frame.url);
    if (known === undefined) this.imageIndex.set(frame.url, frame.index);
    else if (known !== frame.index) this.imageIndex.set(frame.url, null);
  }

  /** 老标注回退匹配：data URL → 帧号（歧义时 null）。 */
  readonly indexForImage = (image: string): number | null => {
    const index = this.imageIndex.get(image);
    return index === undefined ? null : index;
  };

  /* -------------------------------- 缩略图 -------------------------------- */

  getThumb(key: string): string | undefined {
    return this.thumbs.get(key);
  }

  /** 请求时间轴缩略图；重复请求会合并，队列满了就排队（并发上限固定）。 */
  requestThumb(index: number, recordingId?: string): void {
    const key = frameMediaKey(index, recordingId);
    if (this.thumbs.has(key) || this.thumbPending.has(key)) return;
    this.thumbPending.add(key);
    this.thumbQueue.push({ key, index, ...(recordingId === undefined ? {} : { recordingId }) });
    this.pumpThumbs();
  }

  private pumpThumbs(): void {
    while (this.thumbActive < this.thumbConcurrency && this.thumbQueue.length > 0) {
      const task = this.thumbQueue.shift();
      if (!task) break;
      this.thumbActive += 1;
      void this.loadThumb(task).finally(() => {
        this.thumbActive -= 1;
        this.thumbPending.delete(task.key);
        this.pumpThumbs();
      });
    }
  }

  private async loadThumb(task: ThumbTask): Promise<void> {
    const epoch = this.epoch;
    try {
      const url = await this.thumbnailUrl(task, epoch);
      if (epoch !== this.epoch || !url) return;
      touch(this.thumbs, task.key, url, this.thumbLimit);
      this.scheduleNotify();
    } catch {
      // 缩略图失败不影响整帧显示：下次进入视口会重新排一次。
    }
  }

  private async thumbnailUrl(task: ThumbTask, epoch: number): Promise<string | null> {
    if (task.recordingId !== undefined && this.fetcher.thumb) {
      const payload = await this.fetcher.thumb(task.index, task.recordingId);
      if (epoch !== this.epoch) return null;
      if (payload.jpeg) return `data:image/jpeg;base64,${payload.jpeg}`;
    }
    // 旧引擎/实时缓冲：取整帧后在本机降采样一次，仍然只把缩略图留在缓存里。
    const frame = await this.fetchFrame(task.index, task.recordingId);
    if (epoch !== this.epoch || !frame) return null;
    return (await downscaleImage(frame.url, this.thumbEdge)) ?? frame.url;
  }

  /* -------------------------------- 会话生命周期 ------------------------------- */

  /** 丢弃当前会话的全部缓存与排队（迟到响应靠 epoch 失效）。 */
  clear(): void {
    this.epoch += 1;
    this.frames.clear();
    this.frameRequests.clear();
    this.thumbs.clear();
    this.thumbQueue = [];
    this.thumbPending.clear();
    this.imageIndex.clear();
    this.version += 1;
    for (const listener of this.listeners) listener();
  }

  dispose(): void {
    this.clear();
    this.listeners.clear();
  }
}

/** 只订阅缩略图版本：让时间轴（而不是整棵编辑器）随缩略图到达重渲染。 */
export function useFrameMediaVersion(media: FrameMediaSource): number {
  return useSyncExternalStore(media.subscribe, media.getVersion, media.getVersion);
}
