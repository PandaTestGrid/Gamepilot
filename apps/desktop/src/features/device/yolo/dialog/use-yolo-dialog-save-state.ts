/**
 * 保存 / 检测按钮的可用性判定与提示文案（纯派生，不持有状态）。
 *
 * 从 use-yolo-dialog 抽出来，避免"数据是否加载完 / 模型登记状态 / 录制运行中"
 * 这些门禁逻辑和 1500 行的编排 hook 混在一起。
 */
export interface YoloDialogSaveStateInput {
  dataLoaded: boolean;
  assistBusy: boolean;
  visionBusy: boolean;
  visionBatchBusy: boolean;
  saving: boolean;
  recording: boolean;
  running: boolean;
  datasetMode: boolean;
  modelType: string;
  modelInfo: unknown;
  modelRegistered: boolean;
  detectionClasses: readonly string[];
  enabledSamples: number;
  promptCount: number;
  hasSaveDataset: boolean;
  deviceId: string | null | undefined;
  label: string;
}

export interface YoloDialogSaveState {
  detectMode: boolean;
  modelChecking: boolean;
  modelUnregistered: boolean;
  detectChoiceOk: boolean;
  hasReferences: boolean;
  canSave: boolean;
  saveHint: string | null;
}

export function useYoloDialogSaveState(input: YoloDialogSaveStateInput): YoloDialogSaveState {
  const {
    dataLoaded,
    assistBusy,
    visionBusy,
    visionBatchBusy,
    saving,
    recording,
    running,
    datasetMode,
    modelType,
    modelInfo,
    modelRegistered,
    detectionClasses,
    enabledSamples,
    promptCount,
    hasSaveDataset,
    deviceId,
    label,
  } = input;

  // fixed（训练模型）不需要示例：类别来自权重的检测类别选择（可多选，命中任意一个都算这个目标）；
  // 只要组件就绪 + 至少选中一个类别就能保存。
  const detectMode = modelType === 'fixed';
  // 模型登记还没读回来：不按 prompt 默认放行（这里只放行"检查完且已登记"的模型）。
  const modelChecking = !datasetMode && modelInfo === null;
  // 未登记（没有类型也没有登记信息）：不猜 prompt/fixed，检测与保存都拦下。
  // 数据集保存的是训练标注，不依赖当前运行模型，所以只在识别器里拦。
  const modelUnregistered = !datasetMode && modelInfo !== null && modelType === '' && !modelRegistered;
  const detectChoiceOk = !detectMode || detectionClasses.length > 0;
  const hasReferences = enabledSamples > 0 || promptCount > 0;
  const canSave =
    dataLoaded &&
    !assistBusy &&
    !visionBusy &&
    !visionBatchBusy &&
    !saving &&
    !recording &&
    !running &&
    !modelChecking &&
    !modelUnregistered &&
    (datasetMode ? hasSaveDataset : Boolean(deviceId) && label.trim().length > 0 && (detectMode ? detectChoiceOk : hasReferences));
  const saveHint = !dataLoaded
    ? '数据尚未完整加载'
    : recording || running
      ? '请先停止录制或检测再保存'
      : modelChecking
        ? '正在读取模型'
        : modelUnregistered
          ? '模型未登记'
          : datasetMode
            ? !hasSaveDataset
              ? '未配置数据集保存'
              : null
            : !label.trim()
              ? '先填写名称'
              : detectMode && !detectChoiceOk
                ? '先选择检测类别'
                : !detectMode && !hasReferences
                  ? '先添加样本'
                  : null;

  return { detectMode, modelChecking, modelUnregistered, detectChoiceOk, hasReferences, canSave, saveHint };
}
