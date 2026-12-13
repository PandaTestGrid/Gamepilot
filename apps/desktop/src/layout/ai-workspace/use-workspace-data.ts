/**
 * AI 工作台的共享数据：数据集体检 + 选择 + 训练对象（检测/定位器/分类器）+ 基座/参数 + 模型列表。
 *
 * 复用 `useDatasetPreview`（training feature）；工作台只做编排与展示。
 */
import { useCallback, useEffect, useState } from 'react';

import {
  DEFAULT_CLASSIFIER_FORM,
  DEFAULT_IMGSZ,
  type ClassifierFormValue,
  type TrainTarget,
} from '@/components/training/train-target';
import type { AnnotationSnapshot, TrainImageSource } from '@/lib/rpc/training';
import { useScopePreview } from './use-scope-preview';
import { useDatasetPreview } from '@/components/training/use-dataset-preview';
import {
  classifierModels,
  yoloModels,
  type ClassifierDetail,
  type DatasetPreview,
  type TrainStartOptions,
  type YoloModelDetail,
  type YoloModelType,
  type YoloModelsPayload,
} from '@/lib/rpc';
import {
  buildTrainOptions,
  methodOfTarget,
  type WorkspaceBaseMode,
  type WorkspaceBasePreset,
} from './workspace-options';

export type { WorkspaceBaseMode, WorkspaceBasePreset };
export type WorkspaceDevice = NonNullable<TrainStartOptions['device']>;

export interface WorkspaceModelRow {
  readonly name: string;
  readonly detail: YoloModelDetail | null;
  /** 权重类型（模型登记表）：prompt / fixed / 空（未登记） */
  readonly mode: YoloModelType;
}

export function useWorkspaceData(
  open: boolean,
  annotationSnapshot?: AnnotationSnapshot,
  imageSources?: readonly TrainImageSource[],
) {
  const [selectedSources, setSelectedSources] = useState<string[]>([]);
  const [selectedClasses, setSelectedClasses] = useState<string[]>([]);
  const { preview, loading, previewError, reload, progress } = useDatasetPreview(open, (result: DatasetPreview) => {
    setSelectedSources((result.sources ?? []).map((source) => source.workflow));
    setSelectedClasses(result.classes.map((item) => item.label));
  }, annotationSnapshot, imageSources);

  const [modelRows, setModelRows] = useState<WorkspaceModelRow[]>([]);
  const [classifierRows, setClassifierRows] = useState<ClassifierDetail[]>([]);
  const [currentModel, setCurrentModel] = useState('');
  const [currentDetail, setCurrentDetail] = useState<YoloModelDetail | null>(null);

  const [target, setTargetState] = useState<TrainTarget>('detect');
  const [classifierForm, setClassifierForm] = useState<ClassifierFormValue>(DEFAULT_CLASSIFIER_FORM);
  const [baseMode, setBaseMode] = useState<WorkspaceBaseMode>('scratch');
  const [base, setBase] = useState<WorkspaceBasePreset>('yolo11n');
  const [incrementalModel, setIncrementalModel] = useState('');
  const [epochs, setEpochs] = useState(30);
  const [valRatio, setValRatio] = useState(0.2);
  const [imgsz, setImgsz] = useState(DEFAULT_IMGSZ.detect);
  const [device, setDevice] = useState<WorkspaceDevice>('auto');
  const [name, setName] = useState('');

  const applyModels = useCallback((result: YoloModelsPayload): void => {
    const details = result.details ?? {};
    setCurrentModel(result.model);
    setCurrentDetail(details[result.model] ?? null);
    setModelRows(
      result.models.map((modelName) => {
        const detail = details[modelName] ?? null;
        // 类型只读模型登记表；未登记的模型不参与 prompt/fixed 归类。
        const type = detail?.modelType;
        const mode: YoloModelType =
          detail?.registered !== false && (type === 'prompt' || type === 'fixed') ? type : '';
        return { name: modelName, detail, mode };
      }),
    );
    setIncrementalModel((current) => {
      if (current) {
        return current;
      }
      return result.models.find((modelName) => details[modelName]?.modelType === 'fixed') ?? '';
    });
  }, []);

  const refreshModels = useCallback(async (): Promise<void> => {
    try {
      applyModels(await yoloModels());
    } catch {
      // 旧引擎没有模型接口：列表留空，训练仍可用预训练基座
    }
    try {
      setClassifierRows([...(await classifierModels()).models]);
    } catch {
      // 旧引擎没有分类器接口：分类器分区不显示
    }
  }, [applyModels]);

  useEffect(() => {
    if (!open) {
      return;
    }
    let disposed = false;
    void yoloModels()
      .then((result) => {
        if (!disposed) {
          applyModels(result);
        }
      })
      .catch(() => undefined);
    void Promise.resolve()
      .then(() => classifierModels())
      .then((result) => {
        if (!disposed) {
          setClassifierRows([...result.models]);
        }
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
    };
  }, [open, applyModels]);

  const detectRows = modelRows.filter((row) => row.mode === 'fixed');
  // 基座候选：定位器只列定位器，检测只列普通检测器；分类器没有基座
  const baseRows =
    target === 'classifier'
      ? []
      : detectRows.filter((row) => (row.detail?.role === 'locator') === (target === 'locator'));
  const effectiveIncremental = baseRows.some((row) => row.name === incrementalModel) ? incrementalModel : '';
  const method = methodOfTarget(target);
  const scope = useScopePreview(preview, selectedSources, selectedClasses, annotationSnapshot, imageSources, method);
  const scopeImages = scope.preview?.totalImages ?? 0;
  const scopeBoxes = scope.preview?.totalBoxes ?? 0;
  const canTrain =
    !loading && !scope.loading && !scope.error &&
    selectedSources.length > 0 &&
    selectedClasses.length > 0 &&
    scopeImages >= 2 &&
    (target === 'classifier'
      ? selectedClasses.length >= 2 && scope.preview?.ready !== false
      : baseMode === 'scratch' || effectiveIncremental.length > 0);

  const buildOptions = useCallback(
    (): TrainStartOptions =>
      buildTrainOptions({
        target, annotationSnapshot, imageSources, epochs, valRatio, imgsz, device, name,
        classes: selectedClasses, sources: selectedSources, baseMode, base,
        incrementalModel: effectiveIncremental, classifier: classifierForm,
      }),
    [annotationSnapshot, imageSources, base, baseMode, classifierForm, device, effectiveIncremental, epochs, imgsz, name, selectedClasses, selectedSources, target, valRatio],
  );

  const toggleSource = (workflow: string): void =>
    setSelectedSources((current) =>
      current.includes(workflow) ? current.filter((item) => item !== workflow) : [...current, workflow],
    );
  const toggleClass = (label: string): void =>
    setSelectedClasses((current) =>
      current.includes(label) ? current.filter((item) => item !== label) : [...current, label],
    );
  const allClasses = (all: boolean): void =>
    setSelectedClasses(all ? (preview?.classes ?? []).map((item) => item.label) : []);

  /** 换训练对象：基座回到预训练；检测/定位器各自的默认图像尺寸；定位器默认全选类别。 */
  const setTarget = (next: TrainTarget): void => {
    if (next === target) return;
    setTargetState(next);
    setBaseMode('scratch');
    if (next !== 'classifier') setImgsz(DEFAULT_IMGSZ[next]);
    if (next === 'locator') allClasses(true);
  };

  return {
    preview,
    loading,
    previewError,
    progress,
    reload,
    selectedSources,
    selectedClasses,
    scopeImages,
    scopeBoxes,
    scopePreview: scope.preview,
    scopeLoading: scope.loading,
    scopeError: scope.error,
    scopeGroups: scope.preview?.groups ?? [],
    canTrain,
    toggleSource,
    toggleClass,
    allSources: (all: boolean) =>
      setSelectedSources(all ? (preview?.sources ?? []).map((source) => source.workflow) : []),
    allClasses,
    modelRows,
    detectRows,
    baseRows,
    classifierRows,
    currentModel,
    currentDetail,
    visualModelName: modelRows.find((row) => row.mode === 'prompt')?.name ?? '',
    refreshModels,
    target,
    setTarget,
    method,
    partialClasses: selectedClasses.length < (preview?.classes.length ?? 0),
    classifierForm,
    setClassifierForm,
    baseMode,
    setBaseMode,
    base,
    setBase,
    incrementalModel: effectiveIncremental,
    setIncrementalModel,
    epochs,
    setEpochs,
    valRatio,
    setValRatio,
    imgsz,
    setImgsz,
    device,
    setDevice,
    name,
    setName,
    buildOptions,
  };
}

export type WorkspaceData = ReturnType<typeof useWorkspaceData>;
