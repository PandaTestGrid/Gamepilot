/**
 * YOLO 弹窗的标注交互（从 use-yolo-dialog 拆出）：示例框 marks、拖拽画框、ROI、
 * 输入模式（标注/ROI/控制）、删除/启停示例，以及实时检测轮询（previewYolo）。
 */
import {
  type Dispatch,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  type SetStateAction,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import {
  isSampleMark,
  type ExampleMark,
  type Snapshot,
  type YoloPreviewResult,
} from '@/features/device/yolo/dialog/types';
import { containBox } from '@/lib/flow/canvas';
import { messageOf } from '@/lib/errors';
import { assistAnnotate, previewYolo, type YoloPreviewDet } from '@/lib/rpc';
import type { RecordingTake } from '@/features/device/yolo/YoloMediaPanels';
import { useSessionStore } from '@/stores/session.store';
import type { NormRect } from '@/types';
import type { YoloTextPrompt } from '@/lib/rpc/recognizers';
import { validTextPrompts } from './reference-data';
import { assistExamples, templateExampleMarks } from './assist-examples';
import { createClassColors } from './class-colors';
import { annotationFrameKey } from './frame-identity';

/** 采纳检测时用的「当前帧」信息。 */
export interface AdoptFrame {
  readonly imageSourceId?: string;
  readonly recordingId?: string;
  readonly frameIndex?: number;
  readonly imageUrl: string;
  readonly width: number;
  readonly height: number;
}

export interface AdoptOptions {
  /** 只采纳置信度 >= 这个值的框 */
  readonly minConf?: number;
  /** 每帧最多采纳多少个 */
  readonly max?: number;
  /** true：按四舍五入后的 rect 精确去重（自动采纳）；false：按 IoU>0.6（手动采纳） */
  readonly rounded?: boolean;
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function rectOf(det: YoloPreviewDet, frame: AdoptFrame): NormRect {
  const [x1, y1, x2, y2] = det.bbox;
  return [
    clamp01(x1 / Math.max(1, frame.width)),
    clamp01(y1 / Math.max(1, frame.height)),
    clamp01((x2 - x1) / Math.max(1, frame.width)),
    clamp01((y2 - y1) / Math.max(1, frame.height)),
  ];
}

function rectIou(a: NormRect, b: NormRect): number {
  const left = Math.max(a[0], b[0]);
  const top = Math.max(a[1], b[1]);
  const right = Math.min(a[0] + a[2], b[0] + b[2]);
  const bottom = Math.min(a[1] + a[3], b[1] + b[3]);
  const inter = Math.max(0, right - left) * Math.max(0, bottom - top);
  const union = a[2] * a[3] + b[2] * b[3] - inter;
  return union <= 0 ? 0 : inter / union;
}

function roundedKey(rect: NormRect): string {
  return rect.map((value) => Math.round(value * 100)).join(':');
}

/** 跟随检测的结果签名：帧 + 所有影响结果的参数。签名变了就必须重新推理。 */
function followSignature(
  url: string,
  tuning: { conf: number; iou: number; imgsz: number; tile: boolean; tileSize: number; roi: NormRect | null },
): string {
  return JSON.stringify([url, tuning.conf, tuning.iou, tuning.imgsz, tuning.tile, tuning.tileSize, tuning.roi]);
}

interface YoloMarkingOptions {
  deviceId: string;
  mediaSessionId?: string;
  open: boolean;
  label: string;
  detectMode?: boolean;
  previewModel?: string;
  samplePreview?: boolean;
  /**
   * 数据标注的 YOLOE 实时检测走独立的 assist.annotate 通道。
   * 不能用 samplePreview 判断：AI 识别里的 YOLOE 模型同样会让它为真，会把两条链路再次混在一起。
   */
  assistChannel?: boolean;
  /** 模板预览是否也把训练标注当示例（模型训练里标注就是模板）。 */
  previewIncludeAnnotations?: boolean;
  /** 跟随当前帧持续检测（模型训练里切帧/播放时实时出结果）。 */
  detectFollowSnapshot?: boolean;
  textPrompts?: readonly YoloTextPrompt[];
  detectionSource?: 'live' | 'video';
  detectionClasses?: readonly string[];
  videoPlaybackFps?: number;
  videoTake?: RecordingTake | null;
  videoCursorRef?: RefObject<number>;
  setVideoCursor?: (position: number) => void;
  setSnapshot?: Dispatch<SetStateAction<Snapshot | null>>;
  /** 新画的框用的类别（缺省回退识别器名） */
  markLabel: string;
  snapshot: Snapshot | null;
  running: boolean;
  setRunning: Dispatch<SetStateAction<boolean>>;
  setRoi: Dispatch<SetStateAction<NormRect | null>>;
  setFrameNote: Dispatch<SetStateAction<string | null>>;
  setPreview: Dispatch<SetStateAction<YoloPreviewResult | null>>;
  setLocalError: Dispatch<SetStateAction<string | null>>;
  previewIdRef: RefObject<string>;
  conf: number;
  iou: number;
  imgsz: number;
  tile: boolean;
  tileSize: number;
  roi: NormRect | null;
  displayW: number;
  displayH: number;
  /** 嵌入式编辑器不允许控制设备，避免与主画面栏的控制冲突。 */
  standalone?: boolean;
}

export function useYoloMarking({
  deviceId,
  open,
  label,
  detectMode = false,
  previewModel,
  samplePreview = false,
  assistChannel = false,
  previewIncludeAnnotations = false,
  detectFollowSnapshot = false,
  textPrompts = [],
  detectionSource = 'live',
  detectionClasses,
  markLabel,
  snapshot,
  running,
  setRunning,
  setRoi,
  setFrameNote,
  setPreview,
  setLocalError,
  previewIdRef,
  conf,
  iou,
  imgsz,
  tile,
  tileSize,
  roi,
  displayW,
  displayH,
  standalone = false,
}: YoloMarkingOptions) {
  const touchDevice = useSessionStore((state) => state.touch);
  const [colorForClass] = useState(createClassColors);
  const [marks, setMarks] = useState<ExampleMark[]>([]);
  const [sampleCapture, setSampleCapture] = useState(false);
  const [inputMode, setInputMode] = useState<'mark' | 'roi' | 'control'>(standalone ? 'control' : 'mark');
  const [dragging, setDragging] = useState<NormRect | null>(null);
  const dragRef = useRef<{ startX: number; startY: number } | null>(null);
  // 控制模式的指针手势：down/move/up 直接转成设备 touch（move 约 60Hz 限频）
  const controlRef = useRef<{ active: boolean; lastMoveAt: number }>({ active: false, lastMoveAt: 0 });
  const boxRef = useRef<HTMLDivElement>(null);
  const frameAreaRef = useRef<HTMLDivElement>(null);
  const [fitBox, setFitBox] = useState<{ left: number; top: number; width: number; height: number } | null>(
    null,
  );
  const markSeq = useRef(0);
  const refsDirtyRef = useRef(true);
  /** 示例图已经送去引擎落盘缓存：之后的检测/批量只传框，不再重复上传图片。 */
  const markRefsClean = useCallback((): void => {
    refsDirtyRef.current = false;
  }, []);
  /** 强制下次带上示例图（引擎重启/换模型后缓存可能没了）。 */
  const markRefsDirty = useCallback((): void => {
    refsDirtyRef.current = true;
  }, []);
  // 检测参数走 ref：拖滑块不能重启检测循环。否则每一格都会再发一轮预览，
  // 旧请求还在引擎里排队，越积越多直到超时报错，检测就被「主动」停掉了。
  const tuningRef = useRef({ conf, iou, imgsz, tile, tileSize, roi });
  useEffect(() => {
    tuningRef.current = { conf, iou, imgsz, tile, tileSize, roi };
  }, [conf, iou, imgsz, tile, tileSize, roi]);
  const enabledMarks = marks.filter((item) => item.enabled);
  /** 只有样本会写进识别器、被工作流自动化使用；录像标注只当训练数据。 */
  const enabledSamples = enabledMarks.filter(isSampleMark);
  // 画面框的“等比适配盒”：只在容器尺寸或画面分辨率变化时量一次。
  // 之前用常驻 requestAnimationFrame 每帧 getBoundingClientRect —— 每帧强制布局，
  // 和 30fps 实时帧/缩略图批次叠加后主线程几乎没有空档，点击被拖慢。
  const measureFitBox = useCallback((): void => {
    const node = frameAreaRef.current;
    if (!node) return;
    const rect = node.getBoundingClientRect();
    const box = containBox(
      { width: rect.width, height: rect.height },
      { width: Math.max(1, displayW), height: Math.max(1, displayH) },
    );
    if (!box) return;
    setFitBox((previous) =>
      previous &&
      previous.left === box.left &&
      previous.top === box.top &&
      previous.width === box.width &&
      previous.height === box.height
        ? previous
        : box,
    );
  }, [displayW, displayH, frameAreaRef]);
  useLayoutEffect(() => {
    measureFitBox();
    const node = frameAreaRef.current;
    if (!node || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => measureFitBox());
    observer.observe(node);
    return () => observer.disconnect();
  }, [measureFitBox, frameAreaRef]);
  const pointOf = (event: ReactPointerEvent<HTMLDivElement>): [number, number] => {
    const element = boxRef.current;
    if (!element) {
      return [0, 0];
    }
    const bounds = element.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width));
    const y = Math.min(1, Math.max(0, (event.clientY - bounds.top) / bounds.height));
    return [x, y];
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    event.preventDefault();
    const [x, y] = pointOf(event);
    if (inputMode === 'control') {
      controlRef.current = { active: true, lastMoveAt: 0 };
      setFrameNote(null);
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // 指针可能已经释放
      }
      void touchDevice(deviceId, 'down', x, y);
      return;
    }
    dragRef.current = { startX: x, startY: y };
    setDragging([x, y, 0, 0]);
    setFrameNote(null);
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (inputMode === 'control') {
      const control = controlRef.current;
      if (!control.active) {
        return;
      }
      const now = performance.now();
      if (now - control.lastMoveAt < 16) {
        return;
      }
      control.lastMoveAt = now;
      const [x, y] = pointOf(event);
      void touchDevice(deviceId, 'move', x, y);
      return;
    }
    const drag = dragRef.current;
    if (!drag) {
      return;
    }
    const [x, y] = pointOf(event);
    setDragging([
      Math.min(drag.startX, x),
      Math.min(drag.startY, y),
      Math.abs(x - drag.startX),
      Math.abs(y - drag.startY),
    ]);
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>): string | undefined => {
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // 忽略：指针可能已经释放
    }
    if (inputMode === 'control') {
      const control = controlRef.current;
      control.active = false;
      const [x, y] = pointOf(event);
      void touchDevice(deviceId, 'up', x, y);
      return;
    }
    const drag = dragRef.current;
    dragRef.current = null;
    setDragging(null);
    if (!drag) {
      return;
    }
    // 用松手时的真实坐标，而不是上次 pointermove 的 React 状态（可能滞后一帧）。
    const [x, y] = pointOf(event);
    const rect: NormRect = [
      Math.min(drag.startX, x),
      Math.min(drag.startY, y),
      Math.abs(x - drag.startX),
      Math.abs(y - drag.startY),
    ];
    if (rect[2] < 0.02 || rect[3] < 0.02) {
      return;
    }
    if (inputMode === 'roi') {
      setRoi(rect);
      // 一次框选就够：回到标注模式（还要改就再点「重画 ROI」），
      // 否则按钮会一直停在「在画面上拖框…」，看起来像没记下来。
      setInputMode('mark');
      setFrameNote('ROI 已记录：之后只在这个区域内搜索');
      return;
    }
    if (!snapshot) {
      return;
    }
    markSeq.current += 1;
    const id = `m${markSeq.current}`;
    // 新框的类别：选中的类别 → 已有样本的类别（识别器常常只有一类）→ 识别器名。
    // 中间这一档是为了别让「识别器名」凭空变成一个空类别。
    setMarks((current) => {
      const existingSampleLabel = current.find((item) => item.sample !== false)?.label.trim();
      const nextLabel =
        markLabel.trim() || existingSampleLabel || label.trim() || `目标${current.length + 1}`;
      return [
        ...current,
        {
          id,
          rect,
          label: nextLabel,
          enabled: true,
          color: colorForClass(nextLabel),
          image: snapshot.url,
          imageSourceId: snapshot.imageSourceId,
          ...(snapshot.recordingId !== undefined ? { recordingId: snapshot.recordingId } : {}),
          ...(snapshot.frameIndex !== undefined ? { frameIndex: snapshot.frameIndex } : {}),
          width: snapshot.width,
          height: snapshot.height,
          // 右侧显式启动的持续样本模式，与数据标注独立保存。
          sample: sampleCapture,
        },
      ];
    });
    refsDirtyRef.current = true;
    return id;
  };
  const removeMark = (id: string): void => {
    refsDirtyRef.current = true;
    setMarks((current) => current.filter((item) => item.id !== id));
  };

  /** 切换标注/控制：不能把上一模式的手势带过去（否则会拖出一个假框/假滑动）。 */
  const switchInputMode = (mode: 'mark' | 'roi' | 'control'): void => {
    dragRef.current = null;
    controlRef.current.active = false;
    setDragging(null);
    setInputMode(standalone || mode !== 'control' ? mode : 'mark');
    setSampleCapture(false);
  };

  const toggleSampleCapture = (): void => {
    dragRef.current = null;
    setDragging(null);
    setInputMode(standalone && sampleCapture ? 'control' : 'mark');
    setSampleCapture((current) => !current);
  };

  /** 设置面板里的「标记 ROI」：实时检测会挡住拖框，所以先停下来再切模式。 */
  const startRoi = (): void => {
    if (running) {
      setRunning(false);
      setFrameNote('标记 ROI：已停止实时检测');
    }
    switchInputMode('roi');
  };

  const toggleMark = (id: string): void => {
    refsDirtyRef.current = true;
    setMarks((current) =>
      current.map((item) => (item.id === id ? { ...item, enabled: !item.enabled } : item)),
    );
  };

  /** 改某个框的类别（同图可多类）：空值不覆盖。 */
  const setMarkLabel = (id: string, next: string): void => {
    const labelText = next.trim();
    if (!labelText) {
      return;
    }
    refsDirtyRef.current = true;
    setMarks((current) => current.map((item) => (item.id === id ? { ...item, label: labelText } : item)));
  };

  /** 把一组框复制到另一帧（同位置），用于逐帧标注时“复制到下一帧”。 */
  const copyMarks = useCallback((source: readonly ExampleMark[], frame: AdoptFrame): number => {
    if (!frame.imageUrl || source.length === 0) {
      return 0;
    }
    setMarks((current) => {
      const next = [...current];
      for (const mark of source) {
        markSeq.current += 1;
        next.push({
          ...mark,
          id: `m${markSeq.current}`,
          image: frame.imageUrl,
          imageSourceId: frame.imageSourceId,
          ...(frame.recordingId !== undefined ? { recordingId: frame.recordingId } : {}),
          ...(frame.frameIndex !== undefined ? { frameIndex: frame.frameIndex } : {}),
          width: frame.width,
          height: frame.height,
          // 复制到录像帧后就是训练标注，不再算识别器样本。
          sample: false,
        });
      }
      return next;
    });
    refsDirtyRef.current = true;
    return source.length;
  }, []);

  /** 在「样本」和「标注」之间切换（样例会写进识别器，标注只留作训练数据）。 */
  const toggleSample = (id: string): void => {
    refsDirtyRef.current = true;
    setMarks((current) =>
      current.map((item) => (item.id === id ? { ...item, sample: item.sample === false } : item)),
    );
  };

  /** 会话重置：清掉正在拖的框与"示例有变化"标记（供 useYoloSession 打开时调用）。 */
  const resetMarking = useCallback((): void => {
    markSeq.current = 0;
    setInputMode(standalone ? 'control' : 'mark');
    controlRef.current.active = false;
    setSampleCapture(false);
    refsDirtyRef.current = true;
    dragRef.current = null;
    setDragging(null);
  }, [standalone]);

  /** 恢复项目时同步 ID 序号，避免之后新画/采纳的框覆盖已有 ID。 */
  const restoreMarks = useCallback((restored: ExampleMark[]): void => {
    markSeq.current = restored.reduce((max, item) => {
      const match = /^m(\d+)$/.exec(item.id);
      const sequence = match ? Number(match[1]) : 0;
      return Number.isFinite(sequence) ? Math.max(max, sequence) : max;
    }, 0);
    refsDirtyRef.current = true;
    setMarks(restored);
  }, []);

  /**
   * 一次性采纳多帧，只更新一次 marks；按 image+label 分组，去重不扫描其他帧。
   * - 手动：IoU>0.6 视为重复；自动：按取整 rect 精确去重；
   * - minConf/max 对每帧单独应用，保持与逐帧 adoptDets 相同的顺序和颜色。
   * 返回本次新增数量（React 延迟执行 updater 时可能暂为 0）。
   */
  const adoptFrames = useCallback(
    (
      items: readonly { dets: readonly YoloPreviewDet[]; frame: AdoptFrame }[],
      options: AdoptOptions = {},
    ): number => {
      if (!items.some(({ frame }) => frame.imageUrl)) {
        return 0;
      }
      let added = 0;
      setMarks((current) => {
        added = 0;
        const next = [...current];
        type Bucket = { rects: NormRect[]; keys: Set<string> };
        const images = new Map<string, Map<string, Bucket>>();
        const bucketOf = (labels: Map<string, Bucket>, label: string): Bucket => {
          let bucket = labels.get(label);
          if (!bucket) {
            bucket = { rects: [], keys: new Set() };
            labels.set(label, bucket);
          }
          return bucket;
        };
        const labelsOf = (image: string): Map<string, Bucket> => {
          let labels = images.get(image);
          if (!labels) {
            labels = new Map();
            images.set(image, labels);
          }
          return labels;
        };
        for (const { frame } of items) {
          if (frame.imageUrl)
            labelsOf(
              annotationFrameKey('', {
                url: frame.imageUrl,
                width: frame.width,
                height: frame.height,
                recordingId: frame.recordingId,
                frameIndex: frame.frameIndex,
              }),
            );
        }
        for (const mark of current) {
          // 智能标注只与训练标注去重，参考样本不能吞掉同图的训练框。
          if (isSampleMark(mark)) continue;
          const labels = images.get(
            annotationFrameKey('', {
              url: mark.image,
              width: mark.width,
              height: mark.height,
              recordingId: mark.recordingId,
              frameIndex: mark.frameIndex,
            }),
          );
          if (!labels) continue;
          const bucket = bucketOf(labels, mark.label);
          if (options.rounded) bucket.keys.add(roundedKey(mark.rect));
          else bucket.rects.push(mark.rect);
        }
        for (const { dets, frame } of items) {
          if (!frame.imageUrl) continue;
          const labels = labelsOf(
            annotationFrameKey('', {
              url: frame.imageUrl,
              width: frame.width,
              height: frame.height,
              recordingId: frame.recordingId,
              frameIndex: frame.frameIndex,
            }),
          );
          let frameAdded = 0;
          for (const det of dets) {
            if (frameAdded >= (options.max ?? 50)) break;
            if (options.minConf !== undefined && det.conf < options.minConf) continue;
            const rect = rectOf(det, frame);
            if (rect[2] < 0.002 || rect[3] < 0.002) continue;
            const bucket = bucketOf(labels, det.class);
            const key = options.rounded ? roundedKey(rect) : '';
            const duplicate = options.rounded
              ? bucket.keys.has(key)
              : bucket.rects.some((existing) => rectIou(existing, rect) > 0.6);
            if (duplicate) continue;
            markSeq.current += 1;
            next.push({
              id: `m${markSeq.current}`,
              rect,
              label: det.class,
              enabled: true,
              color: colorForClass(det.class),
              image: frame.imageUrl,
          imageSourceId: frame.imageSourceId,
              ...(frame.recordingId !== undefined ? { recordingId: frame.recordingId } : {}),
              ...(frame.frameIndex !== undefined ? { frameIndex: frame.frameIndex } : {}),
              width: frame.width,
              height: frame.height,
              sample: false,
            });
            if (options.rounded) bucket.keys.add(key);
            else bucket.rects.push(rect);
            frameAdded += 1;
            added += 1;
          }
        }
        if (added > 0) refsDirtyRef.current = true;
        return next;
      });
      return added;
    },
    [colorForClass],
  );

  /** 单帧采纳沿用批量实现，返回数量同样是近似值。 */
  const adoptDets = useCallback(
    (dets: readonly YoloPreviewDet[], frame: AdoptFrame, options: AdoptOptions = {}): number =>
      adoptFrames([{ dets, frame }], options),
    [adoptFrames],
  );

  // 检测始终跟随编辑器当前帧（模型训练切帧/播放时会重新检测）。
  const snapshotRef = useRef(snapshot);
  useEffect(() => {
    snapshotRef.current = snapshot;
  }, [snapshot]);
  // 跟随模式上一次推理对应的「帧 + 参数」签名：签名不变才跳过，换帧或调参数都会重检。
  const followSignatureRef = useRef('');
  /** 是否有检测请求还没回来：跨 effect 重启共享，避免在途请求叠成队列。 */
  const detectInFlightRef = useRef(false);
  /** 检测在途状态（给界面显示 loading：首次检测要建示例向量，几秒内没反馈像卡死）。 */
  const [detectPending, setDetectPending] = useState(false);
  const classesKey = JSON.stringify(detectionClasses ?? [label.trim()]);
  // 只有「非跟随的录像源」（单帧检测）靠换帧重启一次；跟随检测自己轮询最新帧，
  // 不能靠 frameKey 重启：每帧重启会在途请求叠成队列（实测把引擎压到几十秒）。
  const frameKey = detectionSource === 'video' && !detectFollowSnapshot ? (snapshot?.url ?? '') : '';
  // Live detection polls; the legacy 'video' source now detects one current snapshot.
  useEffect(() => {
    if (!open || !running) {
      return;
    }
    let cancelled = false;
    let timer: number | undefined;
    /** 已经为「参考图缺失」补传过一次示例图：再失败就真报错，避免死循环。 */
    let refsRetried = false;
    // Sample previews never share the fixed detector's cached reference session.
    const previewId = samplePreview ? crypto.randomUUID() : previewIdRef.current;
    const classes = (JSON.parse(classesKey) as string[]).map((name) => name.trim()).filter(Boolean);
    const tickCurrentAtStart = snapshotRef.current;
    const follow = detectFollowSnapshot && Boolean(tickCurrentAtStart?.url);
    const tick = async (): Promise<void> => {
      if (cancelled) {
        return;
      }
      // 跟随模式每轮读最新帧；非跟随（单帧检测）只用启动时那一帧。
      const tickCurrent = follow ? snapshotRef.current : tickCurrentAtStart;
      const active = marks.filter(
        (item) => item.enabled && (previewIncludeAnnotations || isSampleMark(item)),
      );
      // 数据标注的 YOLOE 只认样本：某类别的样本全关掉，就等于这个类别不参与检测。
      const assistSource = templateExampleMarks(marks);
      if (detectMode && !samplePreview && classes.length === 0) {
        setPreview(null);
        setLocalError('请先选择检测类别');
        setRunning(false);
        return;
      }
      if (follow && !tickCurrent?.url) {
        setPreview(null);
        setLocalError('当前没有可检测的画面');
        setRunning(false);
        return;
      }
      if (!follow && detectionSource === 'video' && !tickCurrent?.url) {
        setPreview(null);
        setLocalError('当前没有可检测的画面，请先选择图片或录像帧');
        setRunning(false);
        return;
      }
      if (assistChannel && !previewModel?.trim()) {
        setPreview(null);
        setLocalError('请先导入并选择 YOLOE 辅助标注模型，再开始样本实时检测');
        setRunning(false);
        return;
      }
      const prompts = validTextPrompts(textPrompts);
      // 真正发给引擎的模板：assist 通道只认样本（标注在无样本类别里兜底）
      const templates = assistChannel ? assistSource : active;
      if (samplePreview && templates.length === 0 && prompts.length === 0) {
        setPreview(null);
        setLocalError(
          assistChannel
            ? '先在样本里启用至少一个类别，再开始实时检测'
            : '先添加图片样本或文字样本，再开始样本实时检测',
        );
        setRunning(false);
        return;
      }
      if (!detectMode && templates.length === 0 && prompts.length === 0) {
        setPreview(null);
        timer = window.setTimeout(() => void tick(), 400);
        return;
      }
      // 跟随循环：同一时刻只允许一个在途请求，effect 重启也不会叠成队列。
      // 单帧检测（非跟随）不设闸：换帧要立刻用新帧重检，旧结果靠 cancelled 丢弃。
      if (follow && detectInFlightRef.current) {
        timer = window.setTimeout(() => void tick(), 120);
        return;
      }
      const ownsInflight = follow;
      if (ownsInflight) detectInFlightRef.current = true;
      setDetectPending(true);
      try {
        const startedAt = Date.now();
        let targetImage: string | undefined;
        let targetId: string | undefined;
        if (follow) {
          // 跟随当前帧：帧和参数都没变才跳过推理；换帧或调参数都自动重检。
          const signature = followSignature(tickCurrent!.url, tuningRef.current);
          if (signature === followSignatureRef.current) {
            timer = window.setTimeout(() => void tick(), 200);
            return;
          }
          targetImage = tickCurrent!.url;
          targetId = crypto.randomUUID();
        } else if (detectionSource === 'video') {
          targetImage = tickCurrent!.url;
          targetId = crypto.randomUUID();
          setPreview(null);
        }
        // 数据标注的 YOLOE 实时检测走独立的 assist.annotate；AI 识别仍走 recognizer.preview。
        if (assistChannel) {
          // 辅助通道每次都要明确的目标图，不依赖引擎的 last_frame 或冻结帧。
          const assistTarget = targetImage ?? tickCurrent?.url;
          if (!assistTarget) {
            throw new Error('当前没有可检测的画面');
          }
          const assistTargetId = targetId ?? crypto.randomUUID();
          const assistResult = await assistAnnotate({
            assistModel: previewModel!.trim(),
            targetImage: assistTarget,
            targetId: assistTargetId,
            // 每类只留少量示例，且示例图只在变化时传一次：整份示例每帧重传会有几十 MB。
            examples: assistExamples(assistSource, refsDirtyRef.current),
            textPrompts: prompts,
            conf: tuningRef.current.conf,
            iou: tuningRef.current.iou,
            imgsz: tuningRef.current.imgsz,
            tile: tuningRef.current.tile,
            tileSize: tuningRef.current.tileSize,
            roi: tuningRef.current.roi ?? null,
          });
          if (!cancelled) {
            if (assistResult.targetId !== assistTargetId) throw new Error('检测结果与当前帧不匹配');
            refsDirtyRef.current = false;
            const allowedLabels = new Set([
              ...active.map((item) => item.label.trim()),
              ...prompts.map((item) => item.label),
            ]);
            setPreview({
              dets: assistResult.dets.filter((det) => allowedLabels.has(det.class)),
              ms: assistResult.ms,
              inferMs: assistResult.inferMs,
              queueMs: assistResult.queueMs,
              wallMs: Date.now() - startedAt,
              device: assistResult.device,
              width: assistResult.width,
              height: assistResult.height,
            });
            setLocalError(null);
            if (follow) followSignatureRef.current = followSignature(tickCurrent!.url, tuningRef.current);
            if (!follow && detectionSource === 'video') {
              setRunning(false);
              return;
            }
          }
          if (!cancelled) {
            timer = window.setTimeout(() => void tick(), follow ? 150 : 30);
          }
          return;
        }
        const result = await previewYolo(deviceId, {
          previewId,
          ...(samplePreview ? { assistModel: previewModel } : detectMode ? { classes } : {}),
          examples: (!samplePreview && detectMode ? [] : active).map((item) => ({
            rect: item.rect,
            label: item.label,
            ...((samplePreview || refsDirtyRef.current) && item.image ? { image: item.image } : {}),
          })),
          textPrompts: detectMode ? [] : prompts,
          conf: tuningRef.current.conf,
          iou: tuningRef.current.iou,
          imgsz: tuningRef.current.imgsz,
          tile: tuningRef.current.tile,
          tileSize: tuningRef.current.tileSize,
          freeze: detectionSource === 'video',
          ...(targetImage ? { targetImage, targetId } : {}),
          roi: tuningRef.current.roi ?? undefined,
        });
        if (!cancelled) {
          if (targetId && result.targetId !== targetId) throw new Error('检测结果与当前帧不匹配');
          refsDirtyRef.current = false;
          const allowedLabels = new Set([
            ...active.map((item) => item.label.trim()),
            ...prompts.map((item) => item.label),
          ]);
          setPreview({
            dets: samplePreview ? result.dets.filter((det) => allowedLabels.has(det.class)) : result.dets,
            ms: result.ms,
            inferMs: result.inferMs,
            queueMs: result.queueMs,
            wallMs: Date.now() - startedAt,
            device: result.device,
            width: result.width,
            height: result.height,
          });
          setLocalError(null);
          if (follow) followSignatureRef.current = followSignature(tickCurrent!.url, tuningRef.current);
          if (!follow && detectionSource === 'video') {
            setRunning(false);
            return;
          }
        }
      } catch (caught) {
        if (!cancelled) {
          const message = messageOf(caught);
          // 引擎侧示例参考图缓存丢了（引擎重启/换模型）：带上示例图重试一次，别直接停掉检测。
          if (assistChannel && message.includes('示例参考图缺失') && !refsRetried) {
            refsRetried = true;
            refsDirtyRef.current = true;
            timer = window.setTimeout(() => void tick(), 120);
            return;
          }
          setLocalError(message);
          setRunning(false);
        }
        return;
      } finally {
        if (ownsInflight) detectInFlightRef.current = false;
        setDetectPending(false);
      }
      if (!cancelled) {
        timer = window.setTimeout(() => void tick(), follow ? 150 : 30);
      }
    };
    void tick();
    return () => {
      cancelled = true;
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    };
  }, [
    open,
    running,
    marks,
    deviceId,
    previewIdRef,
    setLocalError,
    setPreview,
    setRunning,
    detectMode,
    previewModel,
    samplePreview,
    assistChannel,
    previewIncludeAnnotations,
    detectFollowSnapshot,
    textPrompts,
    detectionSource,
    frameKey,
    classesKey,
  ]);

  return {
    marks,
    setMarks,
    enabledMarks,
    enabledSamples,
    detectPending,
    toggleSample,
    dragging,
    setDragging,
    boxRef,
    frameAreaRef,
    fitBox,
    refsDirtyRef,
    markRefsClean,
    markRefsDirty,
    inputMode,
    setInputMode,
    removeMark,
    sampleCapture,
    toggleSampleCapture,
    colorForClass,
    switchInputMode,
    startRoi,
    toggleMark,
    setMarkLabel,
    adoptDets,
    adoptFrames,
    copyMarks,
    restoreMarks,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    markSeq,
    dragRef,
    resetMarking,
  };
}
