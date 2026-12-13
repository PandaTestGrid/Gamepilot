/**
 * 训练数据域：数据集体检 + 训练模型（M0）。
 *
 * 契约由引擎侧 `model.dataset.*` / `model.train.*` 实现：
 *   - `model.dataset.preview`：扫当前工作区的 YOLO 示例/历史帧，统计每个类别的图片/框数、
 *     跨工作流引用与零散历史帧，并给出 warnings / blockers / ready；
 *   - `model.train.start` / `model.train.status` / `model.train.cancel`：后台训练任务；
 *     进度走 `model.train.progress` 通知（前端由 `useTrainJob` 订阅）。
 *   - `model.dataset.export`：导出 YOLO 数据集（v1 UI 不再用，RPC 保留）。
 *
 * 字段名与引擎契约严格一致（改字段名会直接让前后端对不上）。
 */
import { onEngineMessage, rpc } from './transport';

/** 某个类别（= YOLO 识别器 label）的数据体检结果。 */
export interface DatasetClassStat {
  readonly label: string;
  /** 有该类别框的图片数 */
  readonly images: number;
  /** 框（示例）总数 */
  readonly boxes: number;
  /** 多少个工作流里有这个类别的识别器 */
  readonly workflowCount: number;
  /** 该类别的问题提示（例如样本太少、只出现在一个工作流） */
  readonly notes: string[];
}

/** 画面里的一个标注框（归一化 rect）。 */
export interface DatasetBox {
  readonly label: string;
  readonly rect: readonly [number, number, number, number];
}

/** 一个可用于训练的可视样本（缩略图 = `image`，通常是 data URL）。 */
export interface DatasetSample {
  readonly label: string;
  readonly image: string;
  readonly width: number;
  readonly height: number;
  /** 归一化框 [x, y, w, h] */
  readonly rect: readonly [number, number, number, number];
  /** 来源路径（工作流 / 帧），放大预览时展示 */
  readonly source: string;
  /** 这张画面里的框数（一图可多框；旧引擎可能不返回） */
  readonly boxes?: number;
  /** 这张画面的所有框（含各自类别），缩略图/灯箱叠加用；旧引擎可能不返回 */
  readonly boxList?: readonly DatasetBox[];
}

/** Current editor snapshot: images are pooled once, never resolved via historical workspace files. */
export interface AnnotationSnapshot {
  readonly images: readonly string[];
  readonly annotations: readonly {
    readonly imageId: number;
    readonly label: string;
    readonly rect: readonly [number, number, number, number];
    readonly width: number;
    readonly height: number;
  }[];
}

/** 训练数据的一个来源（= 一个工作流）。 */
export interface DatasetSource {
  readonly workflow: string;
  readonly path: string;
  readonly examples: number;
  readonly classes: string[];
}

/** 一个来源组（
ec:<recordingId> / img:<imageId>）的画面与框数。 */
export interface DatasetGroup {
  readonly id: string;
  readonly images: number;
  readonly boxes: number;
}

/** 数据集整体体检结果（弹窗打开时拉一次）。 */
export interface DatasetPreview {
  /** 当前工作区根目录 */
  readonly root: string;
  readonly workflows: {
    readonly name: string;
    readonly path: string;
    readonly yoloRecognizers: number;
    readonly examples: number;
  }[];
  readonly classes: DatasetClassStat[];
  readonly totalImages: number;
  readonly totalBoxes: number;
  /** 历史帧里有、但没有任何示例引用的图片数（不计入训练集） */
  readonly orphanImages: number;
  /** 训练集的可视样本（最多展示前 N 张）；旧引擎可能不返回 */
  readonly samples?: readonly DatasetSample[];
  /** 可视样本分页信息；旧引擎可能不返回。 */
  readonly sampleOffset?: number;
  readonly sampleLimit?: number;
  readonly sampleTotal?: number;
  /** 本次训练数据的来源工作流；旧引擎可能不返回 */
  readonly sources?: readonly DatasetSource[];
  /** 来源组（同一录像 = 一组；分类器按组切分验证集）；旧引擎可能不返回 */
  readonly groups?: readonly DatasetGroup[];
  readonly warnings: string[];
  readonly blockers: string[];
  /** 没有 blockers 才允许导出（训练门槛由 UI 按图片数判断） */
  readonly ready: boolean;
}

/** 导出结果里每个类别的 train/val 切分。 */
export interface DatasetClassResult {
  readonly label: string;
  readonly images: number;
  readonly train: number;
  readonly val: number;
}

/** 导出结果（成功后在弹窗内回显）。 */
export interface DatasetExportResult {
  readonly dir: string;
  readonly classes: DatasetClassResult[];
  readonly images: number;
  readonly boxes: number;
  readonly train: number;
  readonly val: number;
  readonly warnings: string[];
}

/** 体检当前工作区的训练数据。 */
export interface DatasetPreviewScope {
  sources?: string[];
  classes?: string[];
  annotationSnapshot?: AnnotationSnapshot;
  /** 与 `annotationSnapshot.images` 等长；仅用于分组，`recordingId` 只做相等比较 */
  imageSources?: readonly TrainImageSource[];
  /** 决定 blocker 口径：classifier 按框数，yolo 按画面数（缺省 yolo） */
  method?: TrainMethod;
  sampleOffset?: number;
  sampleLimit?: number;
  requestId?: string;
}

export interface DatasetPreviewProgress {
  readonly phase: 'scan' | 'hash' | 'complete';
  readonly completed: number;
  readonly total: number;
}

export function observeDatasetPreview(
  requestId: string,
  onProgress: (progress: DatasetPreviewProgress) => void,
): Promise<() => void> {
  return onEngineMessage((method, params) => {
    if (method !== 'model.dataset.preview.progress' || params.requestId !== requestId) return;
    const { phase, completed, total } = params;
    if (phase !== 'scan' && phase !== 'hash' && phase !== 'complete') return;
    if (typeof completed !== 'number' || typeof total !== 'number' || !Number.isSafeInteger(completed) || !Number.isSafeInteger(total) || completed < 0 || total < completed) return;
    onProgress({ phase, completed, total });
  });
}

export function datasetPreview(scope: DatasetPreviewScope = {}): Promise<DatasetPreview> {
  return rpc<DatasetPreview & { annotationSnapshot?: boolean; annotationFrameIdentity?: boolean }>('model.dataset.preview', { ...scope }).then((result) => {
    if (scope.annotationSnapshot && result.annotationSnapshot !== true) {
      throw new Error('当前引擎不支持当前标注训练，请重启引擎');
    }
    if (scope.annotationSnapshot && result.annotationFrameIdentity !== true) {
      throw new Error('引擎版本未更新，无法安全预览逐帧标注。请保存数据集和本地标注项目后重启应用');
    }
    if (scope.sampleOffset !== undefined || scope.sampleLimit !== undefined) {
      if (result.sampleOffset !== (scope.sampleOffset ?? 0) ||
          result.sampleLimit !== (scope.sampleLimit ?? 12) ||
          typeof result.sampleTotal !== 'number') {
        throw new Error('当前引擎不支持预览分页，请在训练结束后重启引擎');
      }
    }
    return result;
  });
}

/** 把当前工作区的训练数据导出到指定目录（用户已通过原生选目录对话框选好）。 */
export function datasetExport(dir: string): Promise<DatasetExportResult> {
  return rpc<DatasetExportResult>('model.dataset.export', { dir });
}

/* ---------------------------- 训练模型（M0 v1） ---------------------------- */

/** 「开始训练」的可选参数；省略 = 引擎默认（30 epochs / 640 / auto）。 */
export interface TrainStartOptions {
  annotationSnapshot?: AnnotationSnapshot;
  /** 与 `annotationSnapshot.images` 等长的来源（分组切分用） */
  imageSources?: readonly TrainImageSource[];
  /** 训练方法；缺省 yolo */
  readonly method?: TrainMethod;
  /** 仅 yolo：所有类别合并为单类「目标」（定位器） */
  readonly mergeClasses?: boolean;
  /** 验证集切分单位；yolo 缺省 frame，classifier 缺省 group */
  readonly splitBy?: 'frame' | 'group';
  /** 仅 classifier 的参数 */
  readonly classifier?: ClassifierTrainOptions;
  readonly name?: string;
  readonly base?: 'yolo11n' | 'yolo11s';
  readonly epochs?: number;
  readonly imgsz?: number;
  readonly batch?: number;
  /** 验证集图片比例，0 < valRatio < 1；训练集为余下部分。默认 0.2。 */
  readonly valRatio?: number;
  readonly device?: 'auto' | 'cpu' | 'cuda';
  /** 只训选中的类别（preview.classes[].label）；省略 = 全部 */
  classes?: string[];
  /** 只训选中的工作流（preview.sources[].workflow）；省略 = 全部 */
  sources?: string[];
  /** 基座：`yolo11n` / `yolo11s`（从零训练），或已有 detect 模型名（增量训练） */
  baseModel?: string;
}

export interface TrainStartResult {
  readonly jobId: string;
  readonly name: string;
  readonly method?: TrainMethod;
  /** 增量训练时的父模型名（若引擎返回） */
  readonly parent?: string;
}

export type TrainMethod = 'yolo' | 'classifier';

/** 一张图的来源（录像帧）；非录像图片为 null。 */
export type TrainImageSource = { readonly recordingId: string; readonly frameIndex: number } | null;

export type ClassifierInputSize = 'auto' | readonly [number, number];

/** `classifier` 训练参数（`[w,h]` 只允许 48×48 / 32×96 / 64×64 / 96×32）。 */
export interface ClassifierTrainOptions {
  readonly inputSize?: ClassifierInputSize;
  readonly color?: 'rgb' | 'gray';
  /** 框外扩比例（每边），0..0.3 */
  readonly pad?: number;
  readonly augment?: 'standard' | 'light' | 'none';
  readonly seed?: number;
}

export interface ClassifierSplit {
  readonly by: 'frame' | 'group';
  readonly trainGroups: readonly string[];
  readonly valGroups: readonly string[];
  /** 单来源 / 无来源时的退化切分：frame-block / frame-random / image */
  readonly fallback: string | null;
}

export interface ClassifierClassStat {
  readonly label: string;
  readonly support: number;
  readonly correct: number;
  /** support 为 0 时为 null */
  readonly accuracy: number | null;
  readonly precision?: number | null;
  readonly recall?: number | null;
  /** support < 5：指标仅供参考 */
  readonly lowSupport: boolean;
}

/** 分类器训练报告（`model.train.progress` done / `model.train.status` / `classifier.report`）。 */
export interface ClassifierReport {
  readonly method?: 'classifier';
  readonly classes: readonly string[];
  readonly inputSize: readonly [number, number];
  readonly color?: 'rgb' | 'gray';
  readonly pad?: number;
  readonly params?: number;
  readonly onnxBytes?: number;
  readonly opset?: number;
  readonly epochs?: number;
  readonly train: { readonly samples: number; readonly accuracy: number | null };
  readonly val: {
    readonly samples: number;
    readonly frames?: number;
    readonly groups?: readonly string[];
    readonly accuracy: number | null;
    readonly macroF1?: number | null;
  };
  readonly perClass: readonly ClassifierClassStat[];
  /** 行 = 真实，列 = 预测（样本来自验证集） */
  readonly confusion: { readonly labels: readonly string[]; readonly matrix: readonly (readonly number[])[] };
  readonly windowSize?: {
    readonly median: readonly [number, number];
    readonly p10?: readonly [number, number];
    readonly p90?: readonly [number, number];
    readonly aspect?: number;
  };
  readonly split?: ClassifierSplit;
  readonly warnings?: readonly string[];
  readonly inferMsPer100?: number;
}

export type TrainState = 'preparing' | 'dataset' | 'training' | 'saving' | 'done' | 'cancelled' | 'failed';

/** 每一步训练指标（进度事件与 history 共用）。 */
export interface TrainMetrics {
  readonly mAP50?: number;
  readonly mAP50_95?: number;
  readonly precision?: number;
  readonly recall?: number;
  readonly loss?: number;
  readonly box_loss?: number;
  readonly cls_loss?: number;
  readonly dfl_loss?: number;
  /** classifier：验证 loss / 训练集 accuracy / 验证集 accuracy（0..1） */
  readonly valLoss?: number;
  readonly accuracy?: number;
  readonly valAccuracy?: number;
}

/** `model.train.status.history` 里的一项：第 epoch 轮的指标（画实时曲线用）。 */
export type TrainHistoryEntry = { readonly epoch: number } & TrainMetrics;

/** `model.train.progress` 事件载荷（`message` 只用于事件里的过程提示）。 */
export interface TrainProgress {
  readonly jobId: string;
  readonly state: TrainState;
  readonly epoch: number;
  readonly epochs: number;
  /** 0~100 */
  readonly progress: number;
  readonly metrics?: TrainMetrics;
  /** 训练完成后产出的权重路径 / 模型名 */
  readonly model?: string;
  /** 增量训练时基于的父模型名（若引擎返回） */
  readonly parent?: string;
  readonly error?: string;
  readonly message?: string;
  readonly method?: TrainMethod;
  /** 仅 `state:'done'` 且 classifier */
  readonly report?: ClassifierReport;
}

/** 训练状态快照（`model.train.status`）：比进度事件多 history/dataset，少过程提示。 */
export interface TrainStatus extends Omit<TrainProgress, 'message'> {
  /** 已完成的每个 epoch 的指标（重连/重开弹窗时恢复曲线） */
  readonly history: TrainHistoryEntry[];
  /** 本次训练数据集（引擎侧实际用的图片/类别数） */
  readonly dataset: {
    readonly images: number;
    readonly classes: number;
    /** classifier 额外：框数、来源组数、切分 */
    readonly boxes?: number;
    readonly groups?: number;
    readonly split?: ClassifierSplit;
  };
}

/** 开始训练（数据集体检 + 训练在引擎侧后台跑，进度走 `model.train.progress`）。 */
export function trainStart(opts: TrainStartOptions): Promise<TrainStartResult> {
  return rpc<TrainStartResult>('model.train.start', { ...opts });
}

/** 查一次训练任务的权威状态（重连 / 错过事件时兜底）。 */
export function trainStatus(jobId: string): Promise<TrainStatus> {
  return rpc<TrainStatus>('model.train.status', { jobId });
}

/**
 * 查当前/最近一次训练任务（不传 jobId）。
 * 界面重开（关弹窗/刷新）后 jobId 会丢，靠它把正在跑的任务和进度恢复出来；没有任务返回 null。
 */
export function trainCurrent(): Promise<TrainStatus | null> {
  return rpc<TrainStatus | null>('model.train.status', {});
}

/** 取消训练任务（引擎侧停 worker 并清理临时目录）；不传 jobId 取消当前任务。 */
export function trainCancel(jobId?: string): Promise<{ cancelled: boolean }> {
  return rpc<{ cancelled: boolean }>('model.train.cancel', jobId ? { jobId } : {});
}

/** 删除一个权重模型（当前模型会被引擎拒绝：先切走再删）。 */
export function modelRemove(name: string): Promise<{ removed: boolean }> {
  return rpc<{ removed: boolean }>('model.remove', { name });
}
