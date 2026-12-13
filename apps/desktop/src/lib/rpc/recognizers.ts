/** 识别器域：模板/OCR/AI(YOLO) 识别器的增删改查、帧缓冲、模型与组件管理。 */
import { type GraphPayload } from './graph';
import { rpc } from './transport';

/* ---------------------- AI 识别器：详情 / 示例 / 预览 ---------------------- */

/** 读取 AI 识别器的参数与示例（素材区编辑用）。 */
export interface YoloExamplePayload {
  readonly rect: readonly [number, number, number, number];
  readonly label: string;
  readonly image: string;
  readonly width: number;
  readonly height: number;
}

export interface YoloTextPrompt {
  readonly label: string;
  readonly text: string;
}

export interface YoloRecognizerDetail {
  readonly textPrompts?: YoloTextPrompt[];
  readonly label: string;
  /** 保存时写进 spec 的类别：fixed 模型下是一个或多个权重类别名 */
  readonly classes?: readonly string[];
  readonly threshold: number;
  readonly search: 'region' | 'full';
  readonly roi?: readonly [number, number, number, number] | null;
  readonly imgsz: number;
  readonly tile: boolean;
  readonly tileSize: number;
  readonly tileOverlap: number;
  readonly examples: YoloExamplePayload[];
}

export function recognizerDetail(deviceId: string, label: string): Promise<YoloRecognizerDetail> {
  return rpc<YoloRecognizerDetail>('recognizer.detail', { deviceId, label });
}

/** 更新已有 AI 识别器，可同时原子改名。 */
export function updateYoloRecognizer(
  deviceId: string,
  label: string,
  spec: Readonly<Record<string, unknown>>,
  newLabel?: string,
): Promise<{ label: string; labels?: string[]; graph: GraphPayload }> {
  return rpc<{ label: string; labels?: string[]; graph: GraphPayload }>('recognizer.update', {
    deviceId,
    label,
    spec,
    ...(newLabel !== undefined ? { newLabel } : {}),
  });
}

/** 给已有 AI 识别器追加一个示例框（参考帧 = 当前画面）。 */
export function addYoloExample(
  deviceId: string,
  label: string,
  rect: readonly [number, number, number, number],
): Promise<{ label: string; examples: number; graph: GraphPayload }> {
  return rpc<{ label: string; examples: number; graph: GraphPayload }>('recognizer.example', {
    deviceId,
    label,
    rect,
  });
}

/** 帧缓冲元信息（引擎最多保留 1000 帧，前端按帧号懒加载）。 */
export interface FrameMetaPayload {
  readonly count: number;
  readonly firstIndex: number;
  readonly lastIndex: number;
  readonly width: number;
  readonly height: number;
  /** 真实帧号列表（可能跳号），进度条位置按它映射 */
  readonly indices: number[];
}

export function frameMeta(deviceId: string): Promise<FrameMetaPayload> {
  return rpc<FrameMetaPayload>('recognizer.frames.meta', { deviceId });
}

/** 按帧序号取单帧（回放/拖进度条用）。 */
export interface FrameAtPayload {
  readonly index: number;
  /** 调用方请求的帧号（nearest=true 且请求帧已被滚出缓冲时，index 会和它不同） */
  readonly requestedIndex?: number;
  readonly jpeg: string;
  readonly width: number;
  readonly height: number;
  readonly ts: number;
}

/**
 * 按帧序号取单帧。
 *
 * `nearest`：请求的帧已经被环形缓冲挤掉时，返回**帧号最接近**的一帧而不是报错。
 * 回放/预取都该传 true —— 画面帧一直在滚，严格匹配必然会随机失败。
 */
export function frameAt(
  deviceId: string,
  index: number,
  options: { nearest?: boolean } = {},
): Promise<FrameAtPayload> {
  return rpc<FrameAtPayload>('recognizer.frame', {
    deviceId,
    index,
    ...(options.nearest ? { nearest: true } : {}),
  });
}

export interface FrameHistoryItem {
  readonly index: number;
  readonly jpeg: string;
  readonly width: number;
  readonly height: number;
  readonly ts: number;
}

export function frameHistory(deviceId: string, count = 20): Promise<{ frames: FrameHistoryItem[] }> {
  return rpc<{ frames: FrameHistoryItem[] }>('recognizer.frames', { deviceId, count });
}

/**
 * 权重类型（唯一事实来源是模型目录里的 `<name>.json`）：
 * - `prompt`：视觉提示模型，类别由示例/文字提示定义，classes 恒为 []；
 * - `fixed`：固定类别模型，类别在权重里；
 * - `''`：未登记（引擎没有该模型的登记信息）。
 */
export type YoloModelType = 'prompt' | 'fixed' | '';

/** 一个权重模型的元信息（由 `yolo.models.details` 提供）。 */
export interface YoloModelDetail {
  /** 是否已在模型登记表里登记；未登记的模型没有 modelType/classes。 */
  readonly registered?: boolean;
  readonly modelType?: YoloModelType;
  /** 固定类别模型（fixed）里写死的类别名；prompt 模型恒为空数组 */
  readonly classes?: readonly string[];
  readonly metrics?: {
    readonly mAP50?: number;
    readonly mAP50_95?: number;
  };
  readonly base?: string;
  /** 训练注册时间（`YYYY-MM-DDTHH:MM:SS`，本机时区） */
  readonly createdAt?: string;
  readonly sizeMb?: number;
  readonly source?: string;
  /** 增量训练的父模型名 */
  readonly parent?: string;
  /** 定位器（单类「目标」检测器）；缺省 = 普通检测器 */
  readonly role?: 'locator';
}

/** 组件/开发态模型目录里的 .pt 列表。 */
export interface YoloModelsPayload {
  readonly models: readonly string[];
  readonly model: string;
  readonly dir: string;
  /** worker 上报的推理设备：cuda / cpu / 空（未启动） */
  readonly device?: string;
  /** 每个模型的详情（类型/类别/指标）；旧引擎可能不返回 */
  readonly details?: Readonly<Record<string, YoloModelDetail>>;
}

export function yoloModels(): Promise<YoloModelsPayload> {
  return rpc<YoloModelsPayload>('yolo.models');
}

/** 切换默认权重（会重启 worker，下次推理时加载）。 */
export function yoloSetModel(
  model: string,
): Promise<YoloModelsPayload & { reloading: boolean; workerReady: boolean }> {
  return rpc('yolo.model.set', { model });
}

/** 把本机 .pt 复制进模型目录（不传大文件，只传路径）。 */
export function yoloAddModel(path: string): Promise<{ added: string[]; models: string[] }> {
  return rpc<{ added: string[]; models: string[] }>('yolo.model.add', { path });
}

/**
 * 加载权重检查类型/类别并写回模型登记（不切换当前模型）。
 * 未登记的模型用这个动作登记；检查失败会返回引擎错误且不改动登记。
 */
export function yoloInspectModel(model: string): Promise<{
  model: string;
  modelType: YoloModelType;
  details: Readonly<Record<string, YoloModelDetail>>;
}> {
  return rpc('yolo.model.inspect', { model });
}

/** 弹窗「实时检测」预览：用示例框 + 调参在当前画面上跑一次。 */
export interface YoloPreviewDet {
  readonly class: string;
  readonly conf: number;
  readonly bbox: readonly [number, number, number, number];
}

export interface YoloPreviewPayload {
  readonly previewId: string;
  readonly textPrompts?: readonly YoloTextPrompt[];
  /** 独立辅助标注模型，不改变运行模型。 */
  readonly assistModel?: string;
  readonly targetImage?: string;
  readonly targetId?: string;
  readonly classes?: readonly string[];
  readonly examples: ReadonlyArray<{
    readonly rect: readonly [number, number, number, number];
    readonly label: string;
    /** 示例自己的冻结帧（data URL）；只在参数/示例变化时带一次 */
    readonly image?: string;
  }>;
  readonly conf: number;
  readonly iou: number;
  readonly imgsz: number;
  readonly tile: boolean;
  readonly tileSize: number;
  readonly tileOverlap?: number;
  readonly roi?: readonly [number, number, number, number] | null;
  /** true（默认）= 同一 previewId 只取一次帧，标注/检测期间画面不动 */
  readonly freeze?: boolean;
}

export function previewYolo(
  deviceId: string,
  payload: YoloPreviewPayload,
): Promise<{
  targetId?: string;
  dets: YoloPreviewDet[];
  ms: number;
  inferMs: number;
  queueMs: number;
  /** worker 的推理设备：cuda / cpu（界面用来提示快慢） */
  device: string;
  width: number;
  height: number;
}> {
  return rpc('recognizer.preview', { deviceId, ...payload });
}

/* ---------------------- AI 识别器：运行时判定 / 按保存参数试跑 ---------------------- */

/** 运行时投票后的状态：稳定命中 / 待确认 / 未命中。 */
export type YoloRuntimeState = 'confirmed' | 'pending' | 'idle';

/** 运行时判定原因码：解释主界面投屏上的识别器为什么命中/未命中。 */
export type YoloRuntimeReason =
  | 'hit'
  | 'no_hit'
  | 'stale'
  | 'preview_hold'
  | 'unavailable'
  | 'no_image'
  | 'disabled'
  | 'not_loaded'
  | 'skip'
  | 'idle';

/** 工作流里已保存的运行时参数摘要（运行时判定与试跑共用）。 */
export interface YoloRuntimeSpec {
  readonly threshold: number;
  readonly imgsz: number;
  readonly tile: boolean;
  readonly tileSize: number;
  readonly classes: readonly string[];
  readonly roi: readonly [number, number, number, number] | null;
  readonly search: 'region' | 'full';
}

/** 主界面投屏识别此刻的判定（`recognizer.live`）。 */
export interface YoloRuntimeLive {
  readonly label: string;
  readonly exists: boolean;
  readonly enabled: boolean;
  readonly state: YoloRuntimeState;
  readonly score: number;
  readonly reason: YoloRuntimeReason;
  readonly frameIndex: number;
  /** -1 = 还没有结果 */
  readonly resultFrame: number;
  /** -1 = 未知 */
  readonly lagFrames: number;
  readonly frameAgeMs: number;
  readonly vote: number;
  /** 已保存的运行时参数摘要；识别器不存在时 null */
  readonly spec: YoloRuntimeSpec | null;
}

export function recognizerLive(deviceId: string, label: string): Promise<YoloRuntimeLive> {
  return rpc<YoloRuntimeLive>('recognizer.live', { deviceId, label });
}

/** 按已保存参数在当前帧跑一次（`recognizer.probe`），期间运行时识别会暂停几秒。 */
export interface YoloRuntimeProbe {
  readonly label: string;
  /** 像素坐标，和实时检测预览用同一个形状 */
  readonly dets: YoloPreviewDet[];
  readonly ms: number;
  readonly inferMs: number;
  readonly queueMs: number;
  readonly device: string;
  readonly width: number;
  readonly height: number;
  readonly frameIndex: number;
  readonly frameAgeMs: number;
  /** 这次试跑会让运行时识别暂停的时长（毫秒） */
  readonly pausedRuntimeMs: number;
  readonly spec: YoloRuntimeSpec | null;
}

export function probeRecognizer(deviceId: string, label: string): Promise<YoloRuntimeProbe> {
  return rpc<YoloRuntimeProbe>('recognizer.probe', { deviceId, label });
}

/** 不录模板，直接注册一个识别器（AI 识别器用）。 */
export function createRecognizer(
  deviceId: string,
  label: string,
  spec: Readonly<Record<string, unknown>>,
): Promise<{ label: string; labels?: string[]; graph: GraphPayload }> {
  return rpc<{ label: string; labels?: string[]; graph: GraphPayload }>('recognizer.create', {
    deviceId,
    label,
    spec,
  });
}

/* ---------------------- 识别器参数（启停/阈值/搜索范围） ---------------------- */

export function setRecognizerEnabled(
  deviceId: string | undefined,
  label: string,
  enabled: boolean,
  workflowRoot?: string,
): Promise<{ label: string; enabled: boolean; graph?: GraphPayload }> {
  return rpc('recognizer.enabled', {
    ...(deviceId ? { deviceId } : {}),
    label,
    enabled,
    ...(workflowRoot ? { workflowRoot } : {}),
  });
}

export function setRecognizerThreshold(deviceId: string, label: string, threshold: number): Promise<void> {
  return rpc<void>('recognizer.threshold', { deviceId, label, threshold });
}

export function setRecognizerSearch(
  deviceId: string,
  label: string,
  search: 'region' | 'full',
): Promise<{ label: string; search: 'region' | 'full' }> {
  return rpc<{ label: string; search: 'region' | 'full' }>('recognizer.search', {
    deviceId,
    label,
    search,
  });
}

/* ---------------------- AI（YOLO）识别组件：可选下载的独立 worker ---------------------- */

export interface YoloComponentStatus {
  readonly installed: boolean;
  readonly version: string | null;
  readonly path: string;
  readonly sizeMb: number;
  readonly manifest: Readonly<Record<string, unknown>>;
}

export interface YoloStatusRuntime {
  readonly [key: string]: unknown;
  /** 当前权重的类型：prompt / fixed / 空（未登记） */
  readonly modelType?: YoloModelType;
  /** 当前权重是否已登记 */
  readonly modelRegistered?: boolean;
}

export interface YoloStatusPayload {
  readonly component: YoloComponentStatus;
  readonly runtime: YoloStatusRuntime;
}

export interface YoloProgressPayload {
  readonly state: 'downloading' | 'extracting' | 'verifying' | 'done' | 'error';
  readonly progress?: number;
  readonly stage?: string;
  readonly error?: string;
  readonly status?: YoloComponentStatus;
}

/** 后台预热 worker（加载模型，不跑推理）；返回同 status。 */
export function yoloWarmup(): Promise<YoloStatusPayload> {
  return rpc<YoloStatusPayload>('yolo.warmup', {});
}

/** 预热用的示例框（给了就把 worker 的示例配置一起建好，首次检测不用再等）。 */
export interface YoloAssistWarmupExample {
  readonly rect: readonly [number, number, number, number];
  readonly label: string;
  readonly image?: string;
}

/**
 * 后台预热本地 YOLOE 辅助标注模型：切到该引擎时先加载，首次标注不用等十几秒。
 * 传 `examples` 时顺带应用示例配置（worker 重建视觉向量那几秒也挪到这里）。
 */
export function yoloAssistWarmup(
  assistModel: string,
  examples?: readonly YoloAssistWarmupExample[],
  textPrompts?: readonly YoloTextPrompt[],
): Promise<{ model: string; device: string }> {
  return rpc<{ model: string; device: string }>('yolo.assist.warmup', {
    assistModel,
    ...(examples?.length ? { examples } : {}),
    ...(textPrompts?.length ? { textPrompts } : {}),
  });
}

/** 组件与 worker 状态（未安装时 component.installed=false）。 */
export function yoloStatus(): Promise<YoloStatusPayload> {
  return rpc<YoloStatusPayload>('yolo.status');
}

/** 安装组件：source 省略时由引擎读 GAMEPILOT_YOLO_COMPONENT_URL；进度走 `yolo.progress`。 */
export function yoloInstall(source?: string): Promise<{ accepted: boolean }> {
  return rpc<{ accepted: boolean }>('yolo.install', source ? { source } : {});
}

export function yoloRemove(): Promise<YoloComponentStatus> {
  return rpc<YoloComponentStatus>('yolo.remove');
}

/* ---------------------- OCR ---------------------- */

export interface OcrStatusPayload {
  readonly modelId: string;
  readonly modelName: string;
  readonly sizeMb: number;
  readonly state: 'not_downloaded' | 'downloading' | 'downloaded' | 'ready' | 'error';
  readonly downloaded: boolean;
  readonly loaded: boolean;
  readonly progress: number;
  readonly downloadedBytes: number;
  readonly totalBytes: number;
  readonly stage: string;
  readonly error: string | null;
}

export interface OcrBoxItem {
  readonly text: string;
  readonly score: number;
  readonly rect: readonly [number, number, number, number];
}

export interface OcrRecognizeResult {
  readonly text: string;
  readonly score: number;
  readonly items: readonly OcrBoxItem[];
  readonly cancelled?: boolean;
  readonly error?: string;
  readonly deviceId?: string;
}

export interface OcrRecognizeAccepted {
  readonly accepted: boolean;
  readonly reason?: string;
}

export function ocrStatus(): Promise<OcrStatusPayload> {
  return rpc<OcrStatusPayload>('ocr.status');
}

export function ocrLoad(): Promise<OcrStatusPayload> {
  return rpc<OcrStatusPayload>('ocr.load');
}

export function ocrRecognize(
  deviceId: string,
  rect?: readonly [number, number, number, number],
): Promise<OcrRecognizeAccepted> {
  return rpc<OcrRecognizeAccepted>('ocr.recognize', rect ? { deviceId, rect } : { deviceId });
}

export function ocrCancel(): Promise<{ readonly cancelled: boolean }> {
  return rpc<{ readonly cancelled: boolean }>('ocr.cancel');
}
