/**
 * 帧缓存与画面显示（从 YoloRecognizerDialog 拆出）：
 * 冻结快照、按 index 懒取帧、显示/回退/同步进度。
 *
 * 帧与缩略图的实际缓存放在 `frame-media-store.ts`（外部 store，避免每批缩略图都重渲染
 * 整棵编辑器）；这里只保留“当前画面/光标/回放”的会话编排。
 */
import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

import type { RecordingTake } from '@/features/device/yolo/YoloMediaPanels';
import type { FrameSource, Snapshot, YoloPreviewResult } from '@/features/device/yolo/dialog/types';
// 命名空间导入：帧/缩略图 RPC 是可选能力（旧引擎没有 recording.thumbAt），
// 测试也常只 mock 一部分方法；用命名导入会在“缺失导出”时直接抛错。
import * as rpc from '@/lib/rpc';
import { useSessionStore } from '@/stores/session.store';

import { FrameMediaStore, THUMB_EDGE, type FrameMediaFetcher } from './frame-media-store';

interface YoloFramesOptions {
  deviceId: string;
  mediaSessionId?: string;
  open: boolean;
  editLabel: string | null;
  /** 弹窗会话号：异步取帧回来时判断结果是否过期 */
  sessionRef: RefObject<number>;
  previewIdRef: RefObject<string>;
  takingRef: RefObject<RecordingTake | null>;
  setPreview: Dispatch<SetStateAction<YoloPreviewResult | null>>;
  setFrameNote: Dispatch<SetStateAction<string | null>>;
}

export function useYoloFrames({
  deviceId,
  mediaSessionId,
  open,
  editLabel,
  sessionRef,
  previewIdRef,
  takingRef,
  setPreview,
  setFrameNote,
}: YoloFramesOptions) {
  // 打开弹窗时冻结一张画面：标注/调参/检测都在静态图上做，画面不会动、框也不会闪
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  // 帧缓冲元信息（引擎保留最近若干帧）：按 index 懒加载，不在前端存上千张图
  const bufferRef = useRef<{ indices: number[] } | null>(null);
  const frameSessionActiveRef = useRef(open);
  const [cursor, setCursor] = useState(0);
  const cursorRef = useRef(0);
  const lastIndexRef = useRef<number | null>(null);
  const [playing, setPlaying] = useState(false);
  /** 回放帧率（界面上的 fps 选择，仿 Sequencer 的 30 fps 下拉） */
  const [playbackFps, setPlaybackFps] = useState(8);
  const [following, setFollowing] = useState(false);
  // 取帧是并发的：只用最后一次请求的结果更新画面，避免慢请求把新画面盖回去
  const frameSeqRef = useRef(0);

  // 取帧闭包读最新归属（设备或数据集媒体会话）。ref 只在异步取帧回调里读取，
  // 不在 render 期读，因此不会影响渲染；规则的启发式在这里不适用。
  const ownerRef = useRef({ deviceId, mediaSessionId });
  useEffect(() => {
    ownerRef.current = { deviceId, mediaSessionId };
  }, [deviceId, mediaSessionId]);
  // 缓存按“一次弹窗会话”存活：缩略图/整帧都只在这里，会话重置时 clear()。
  // eslint-disable-next-line react-hooks/refs -- 上面的 ref 只在 store 的异步 fetcher 里读取
  const [media] = useState(() => {
    const fetcher: FrameMediaFetcher = {
      frame: (index, recordingId) => {
        const owner = ownerRef.current;
        return recordingId
          ? rpc.recordingFrameAt(owner.mediaSessionId ?? owner.deviceId, recordingId, index)
          : rpc.frameAt(owner.deviceId, index, { nearest: true });
      },
      // 旧引擎没有 recording.thumbAt 时不注册，store 会退回整帧 + 本机降采样。
      ...(typeof rpc.recordingThumbAt === 'function'
        ? {
            thumb: (index: number, recordingId: string) => {
              const owner = ownerRef.current;
              return rpc.recordingThumbAt(
                owner.mediaSessionId ?? owner.deviceId,
                recordingId,
                index,
                THUMB_EDGE,
              );
            },
          }
        : {}),
    };
    return new FrameMediaStore(fetcher);
  });

  const setCursorAt = useCallback((position: number): void => {
    cursorRef.current = position;
    setCursor(position);
  }, []);

  const frameOwner = mediaSessionId ?? deviceId;
  // Dataset media survives physical device reconnects; recognizer frames remain device-owned.
  useEffect(() => {
    frameSessionActiveRef.current = open;
    return () => {
      frameSessionActiveRef.current = false;
      sessionRef.current += 1;
      media.clear();
    };
  }, [open, frameOwner, editLabel, sessionRef, media]);

  /** 取一帧（带缓存）。取不到返回 null —— 调用方决定是回退还是忽略。 */
  const getFrame = useCallback(
    (absolute: number, recordingId?: string) => {
      if (!frameSessionActiveRef.current) return Promise.resolve(null);
      return media.fetchFrame(absolute, recordingId);
    },
    [media],
  );

  /** 用引擎当前的真实缓冲同步进度条（帧号会跳号，缓冲也会被新帧挤动）。 */
  const syncBuffer = useCallback(
    async (displayedIndex: number | null): Promise<void> => {
      const token = sessionRef.current;
      try {
        const meta = await rpc.frameMeta(deviceId);
        if (token !== sessionRef.current) {
          return;
        }
        const indices = Array.isArray(meta?.indices) ? meta.indices : [];
        if (!meta || !meta.count || indices.length === 0) {
          bufferRef.current = null;
          return;
        }
        const next = { indices: [...indices] };
        bufferRef.current = next;
        if (displayedIndex !== null) {
          const position = indices.indexOf(displayedIndex);
          setCursorAt(position >= 0 ? position : indices.length - 1);
        }
      } catch {
        // 老引擎没有 meta：维持旧列表，取不到帧时再回退
      }
    },
    [deviceId, sessionRef, setCursorAt],
  );

  const captureSnapshot = useCallback(
    (keepPreview = false): void => {
      const token = sessionRef.current;
      const current = useSessionStore.getState().frames[deviceId];
      if (!current?.imageUrl) {
        if (token === sessionRef.current) {
          setSnapshot(null);
        }
        return;
      }
      const width = current.resolution[0];
      const height = current.resolution[1];
      // 帧图是 blob URL，会被下一帧替换/回收：转成 data URL 才冻得住
      void fetch(current.imageUrl)
        .then((response) => response.blob())
        .then(
          (blob) =>
            new Promise<string>((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => {
                if (typeof reader.result === 'string') {
                  resolve(reader.result);
                } else {
                  reject(new Error('读不出画面数据'));
                }
              };
              reader.onerror = () => reject(reader.error ?? new Error('读取画面失败'));
              reader.readAsDataURL(blob);
            }),
        )
        .then((url) => {
          if (token === sessionRef.current) {
            setSnapshot({ url, width, height });
          }
        })
        .catch(() => {
          if (token === sessionRef.current) {
            setSnapshot({ url: current.imageUrl, width, height });
          }
        });
      // 新会话 = 引擎也换一张冻结帧。停止检测时传 keepPreview：保留上一次的检测结果/统计，
      // 只是把画面冻在当前帧，避免"结果框还挂着、背景却是打开弹窗时的老画面"。
      if (!keepPreview) {
        previewIdRef.current = crypto.randomUUID();
        setPreview(null);
      }
    },
    [deviceId, previewIdRef, sessionRef, setPreview],
  );

  /** 把某一帧显示到画面上；帧被挤掉时自动落到最近一帧，绝不把引擎报错抛给用户。
   *  recordingId 可以显式传入：切换录制时不要靠 ref 猜，免得拿错录制的帧号。 */
  const showFrame = useCallback(
    async (absolute: number, source: FrameSource, recordingIdOverride?: string): Promise<void> => {
      if (source === 'prefetch') {
        await getFrame(absolute, recordingIdOverride ?? takingRef.current?.recordingId);
        return;
      }
      const token = sessionRef.current;
      const seq = ++frameSeqRef.current;
      const recordingId =
        recordingIdOverride ??
        (source === 'seek' || source === 'playback' || source === 'history'
          ? takingRef.current?.recordingId
          : undefined);
      const fetched = await getFrame(absolute, recordingId);
      if (token !== sessionRef.current || seq !== frameSeqRef.current) {
        return;
      }
      if (fetched) {
        setSnapshot({
          url: fetched.url,
          width: fetched.width,
          height: fetched.height,
          ...(recordingId ? { recordingId, frameIndex: fetched.index } : {}),
        });
        lastIndexRef.current = fetched.index;
        if (source === 'seek' && fetched.index !== absolute) {
          setFrameNote('画面刷新很快，这一帧已被挤掉 · 已跳到最近保留的一帧');
          await syncBuffer(fetched.index);
        }
        return;
      }
      if (recordingId || source === 'playback') {
        setFrameNote('录制帧暂时无法读取，请重试');
        return;
      }
      // 旧引擎（不认识 nearest）或这一次取帧失败：退到最新画面，别让对话框停在一张取不到的脸上
      const meta = await rpc.frameMeta(deviceId).catch(() => null);
      if (token !== sessionRef.current || seq !== frameSeqRef.current) {
        return;
      }
      const indices = Array.isArray(meta?.indices) ? meta.indices : [];
      const latest = indices[indices.length - 1];
      if (latest === undefined) {
        setFrameNote('画面还没准备好');
        return;
      }
      const fallback = await getFrame(latest);
      if (token !== sessionRef.current || seq !== frameSeqRef.current || !fallback) {
        return;
      }
      setSnapshot({ url: fallback.url, width: fallback.width, height: fallback.height });
      lastIndexRef.current = fallback.index;
      await syncBuffer(fallback.index);
      setFrameNote(source === 'seek' ? '这一帧已经取不到了 · 已跳到最新画面' : '已跳到最新画面');
    },
    [deviceId, getFrame, sessionRef, setFrameNote, syncBuffer, takingRef],
  );

  return {
    snapshot,
    setSnapshot,
    cursor,
    setCursorAt,
    cursorRef,
    playing,
    setPlaying,
    following,
    setFollowing,
    playbackFps,
    setPlaybackFps,
    frameSeqRef,
    lastIndexRef,
    bufferRef,
    media,
    captureSnapshot,
    showFrame,
    getFrame,
  };
}
