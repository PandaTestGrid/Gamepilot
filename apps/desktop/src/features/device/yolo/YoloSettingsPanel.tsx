import {
  lazy,
  Suspense,
  useState,
  type Dispatch,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from 'react';

import { trainingPayload, type TrainingPayload } from '@/lib/annotation-snapshot';
import { YoloDatasetTab } from '@/features/device/yolo/YoloDatasetTab';
import { YoloSamplesTab } from '@/features/device/yolo/YoloSamplesTab';
import { isSampleMark, type ExampleMark } from '@/features/device/yolo/dialog/types';
import { messageOf } from '@/lib/errors';
import { type YoloComponentStatus, type YoloModelDetail, type YoloModelType, type YoloPreviewDet } from '@/lib/rpc';
import type { YoloTextPrompt } from '@/lib/rpc/recognizers';
import type { NormRect } from '@/types';

/** 模型选择/管理弹窗（按需加载，避免 features 间静态依赖）。 */
const ModelSelectorDialog = lazy(async () => {
  const module = await import('@/components/training/ModelSelectorDialog');
  return { default: module.ModelSelectorDialog };
});

/** AI 工作台（全屏）：左导航 + 数据集/训练/评估/模型。按需加载，避免跨 feature 静态依赖。 */
const AiWorkspace = lazy(async () => {
  const module = await import('@/layout/ai-workspace/AiWorkspace');
  return { default: module.AiWorkspace };
});

type WorkspaceTab = 'dataset' | 'training' | 'eval' | 'models';

export interface YoloSettingsMark {
  readonly id: string;
  readonly rect: NormRect;
  readonly label: string;
  readonly enabled: boolean;
  readonly color: string;
  readonly image: string;
  readonly width: number;
  readonly height: number;
  /** 未设置/true = 样本；false = 只作录像标注（训练数据）。 */
  readonly sample?: boolean;
  /** 来自录像时的帧号与录像 id（界面上标出这一框是哪一帧）。 */
  readonly recordingId?: string;
  readonly frameIndex?: number;
}

export interface YoloSettingsPreview {
  dets: YoloPreviewDet[];
  ms: number;
  inferMs: number;
  queueMs: number;
  wallMs: number;
  device: string;
  width: number;
  height: number;
}

export interface YoloSettingsPanelProps {
  readonly deviceId?: string;
  editorMode?: 'recognizer' | 'dataset';
  annotationMode?: boolean;
  saveActions?: ReactNode;
  /** 识别器编辑器里的「运行时判定」面板（标注数据集不渲染）。 */
  runtimeCheck?: ReactNode;
  /** 切换类别时清掉画面选中框。 */
  onClearMarkSelection?: () => void;
  sampleCapture?: boolean;
  onToggleSampleCapture?: () => void;
  textPrompts?: YoloTextPrompt[];
  assistModels?: readonly string[];
  assistModel?: string;
  onAssistModelChange?: (name: string) => void;
  assistBusy?: boolean;
  /** 本地 YOLOE 模型是否正在后台加载（切到 YOLOE 时预热） */
  assistWarming?: boolean;
  /** 预热失败的原因（显示在 YOLOE 面板顶部） */
  assistWarmError?: string | null;
  visionPanelOpen?: boolean;
  assistCount?: number;
  assistAutoNext?: boolean;
  onAssistAutoNextChange?: (value: boolean) => void;
  onRunAssist?: () => void;
  onAdoptAssist?: () => void;
  onAdoptAllAssist?: () => void;
  currentAssistCount?: number;
  selectedMarkId?: string | null;
  onJumpToMark?: (id: string) => void;
  marks: YoloSettingsMark[];
  /** Dataset sidebar rows for the active frame; omitted callers retain the marks fallback. */
  currentFrameMarks?: readonly ExampleMark[];
  enabledMarks: YoloSettingsMark[];
  /** 只属于「样本」的框（会写进识别器、被工作流自动化使用）。 */
  enabledSamples?: YoloSettingsMark[];
  /** 在「样本」和「标注」之间切换。 */
  refsDirtyRef: RefObject<boolean>;
  setMarks: Dispatch<SetStateAction<YoloSettingsMark[]>>;
  toggleMark: (id: string) => void;
  removeMark: (id: string) => void;
  isEditMode: boolean;
  label: string;
  setLabelOverride: Dispatch<SetStateAction<string | null>>;
  /** 「当前标注类别」：新画的框用它（空 = 回退识别器名） */
  markLabel: string;
  setMarkLabel: (value: string) => void;
  /** 改某个已画框的类别（同图可多类） */
  setMarkClass: (id: string, next: string) => void;
  /** 采纳当前实时检测结果（转成标注框） */
  adoptDets: () => void;
  /** 当前可采纳的检测框数量 */
  adoptableCount: number;
  /** 实时检测/回放时自动采纳检测结果 */
  autoAdopt: boolean;
  setAutoAdopt: (value: boolean) => void;
  conf: number;
  setConf: Dispatch<SetStateAction<number>>;
  iou: number;
  setIou: Dispatch<SetStateAction<number>>;
  imgsz: number;
  setImgsz: Dispatch<SetStateAction<number>>;
  tile: boolean;
  setTile: Dispatch<SetStateAction<boolean>>;
  tileSize: number;
  setTileSize: Dispatch<SetStateAction<number>>;
  search: 'region' | 'full';
  roi: NormRect | null;
  setRoi: Dispatch<SetStateAction<NormRect | null>>;
  /** 当前画面分辨率：ROI 矢量示意按它的比例画 */
  roiResolution?: readonly [number, number] | null;
  /** 切到画面上的 ROI 拖框模式（会先停掉实时检测） */
  onStartRoi: () => void;
  /** 画面当前就在 ROI 模式下（按钮高亮） */
  roiModeActive: boolean;
  setSearch: Dispatch<SetStateAction<'region' | 'full'>>;
  modelInfo: { models: string[]; model: string; device?: string } | null;
  modelBusy: boolean;
  running: boolean;
  switchModel: (name: string) => Promise<void>;
  addModel: () => Promise<void>;
  deviceChip: { text: string; tone: string; dot: string; title: string } | null;
  modelNote: string | null;
  modelUnavailable: boolean;
  ready: boolean;
  status: YoloComponentStatus | null;
  installFromFile: () => Promise<void>;
  checkingComponent: boolean;
  installing: boolean;
  loading: boolean;
  progress: number;
  stage: string;
  install: (source?: string) => Promise<void>;
  error: string | null;
  refresh: () => Promise<void>;
  runtimeError: string | null;
  preview: YoloSettingsPreview | null;
  previewDevice: string;
  toggleDetection: () => void;
  /** 模型训练里对当前帧做一次模板检测（单帧，不轮询）。 */
  detectCurrentFrame?: () => void;
  /** 编辑器里的本地错误（例如检测前没有模板）。 */
  localError?: string | null;
  detectionClasses?: readonly string[];
  onDetectionClassesChange?: (classes: readonly string[]) => void;
  detectionSource?: 'live' | 'video';
  onDetectionSourceChange?: (source: 'live' | 'video') => void;
  videoDetectionAvailable?: boolean;
  /** 当前权重类型：prompt（视觉提示，靠示例定义类别）/ fixed（训练模型，类别固定）/ 空（未登记） */
  modelType: YoloModelType;
  /** 当前权重是否已登记（`yolo.status.runtime.modelRegistered`） */
  modelRegistered: boolean;
  /** 当前权重详情（fixed 模式展示固定类别/指标） */
  modelDetail: YoloModelDetail | null;
  /** 模型切换/删除后让父级重拉 yolo.models（面板据此更新模式卡） */
  onRefreshModels: () => void;
}

/**
 * AI 识别右栏外壳：顶部当前模型 + 「样本 / 标注数据集」页签，两个页签各自一个组件、各自的底栏。
 * 样本页签 = 类别与样本、智能标注、检测配置、检测与保存；标注数据集页签 = 数据展示 + 开始训练。
 */
export function YoloSettingsPanel(props: YoloSettingsPanelProps): ReactNode {
  const {
    editorMode = 'recognizer',
    textPrompts = [],
    marks,
    modelInfo,
    modelBusy,
    running,
    modelType,
    modelRegistered,
    ready,
    error,
    runtimeError,
    refresh,
    onRefreshModels,
  } = props;
  const [selectorOpen, setSelectorOpen] = useState(false);
  const [workspaceTab, setWorkspaceTab] = useState<WorkspaceTab | null>(null);
  const [training, setTraining] = useState<TrainingPayload | undefined>();
  const promptMode = modelType === 'prompt';
  // 未登记：不猜 prompt/fixed，界面上明确给状态，检测与新增都拦下。
  const modelUnregistered = modelType === '' && !modelRegistered;
  const datasetMode = editorMode === 'dataset';
  const panelTab = datasetMode ? 'labels' : 'samples';
  const hasReferences =
    marks.some((mark) => isSampleMark(mark) && mark.enabled) ||
    textPrompts.some((prompt) => prompt.label.trim() && prompt.text.trim());
  const header = (
    <>
      {!datasetMode ? (
        <div className="flex min-w-0 items-center gap-2 text-badge" data-testid="yolo-current-model">
          <span className="min-w-0 flex-1 truncate text-fg" title={modelInfo?.model ?? ''}>
            {modelInfo?.model ?? '未选择模型'}
          </span>
          {modelUnregistered ? (
            <span
              data-testid="yolo-model-unregistered"
              className="shrink-0 rounded-sm border border-pending/40 px-1 text-[10px] text-pending"
            >
              未登记
            </span>
          ) : null}
          <button
            type="button"
            data-testid="yolo-model-switch"
            disabled={modelBusy || running}
            onClick={() => setSelectorOpen(true)}
            className="h-6 shrink-0 rounded-sm px-2 text-dim hover:bg-raised hover:text-fg disabled:opacity-40"
          >
            切换
          </button>
        </div>
      ) : null}
      {runtimeError || (ready && error) ? (
        <p role="alert" className="text-badge text-failed">
          {runtimeError || messageOf(error)}
          <button type="button" onClick={() => void refresh()} className="ml-2 underline hover:text-fg">
            重试
          </button>
        </p>
      ) : null}
    </>
  );
  return (
    <aside
      data-testid="yolo-settings"
      className="flex h-[min(54vh,480px)] min-h-[240px] flex-col overflow-hidden border-t border-line bg-canvas sm:h-auto sm:min-h-0 sm:border-t-0"
    >
      {panelTab === 'labels' ? (
        <YoloDatasetTab
          props={props}
          onStartTraining={() => {
            setTraining(trainingPayload(props.marks));
            setWorkspaceTab('training');
          }}
        >
          {header}
        </YoloDatasetTab>
      ) : (
        <YoloSamplesTab
          props={props}
          showCategories={promptMode}
          hasReferences={hasReferences}
          onOpenSelector={() => setSelectorOpen(true)}
        >
          {header}
        </YoloSamplesTab>
      )}

      {workspaceTab ? (
        <Suspense fallback={null}>
          <AiWorkspace
            open
            initialTab={workspaceTab}
            annotationSnapshot={training?.annotationSnapshot}
            imageSources={training?.imageSources}
            onClose={() => { setWorkspaceTab(null); setTraining(undefined); }}
            onChanged={onRefreshModels}
          />
        </Suspense>
      ) : null}
      {selectorOpen ? (
        <Suspense fallback={null}>
          <ModelSelectorDialog
            open
            currentModel={modelInfo?.model}
            onClose={() => setSelectorOpen(false)}
            onChanged={onRefreshModels}
          />
        </Suspense>
      ) : null}
    </aside>
  );
}
