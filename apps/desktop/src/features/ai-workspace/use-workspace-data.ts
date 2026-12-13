/**
 * AI 工作台的共享数据：数据集体检 + 选择 + 基座/参数 + 模型列表。
 *
 * 复用 `useDatasetPreview`（training feature）；工作台只做编排与展示。
 */
import { useCallback, useEffect, useState } from 'react';

import { useDatasetPreview } from '@/features/recognizers/training/use-dataset-preview';
import {
  yoloModels,
  type DatasetPreview,
  type TrainStartOptions,
  type YoloModelDetail,
  type YoloModelsPayload,
} from '@/lib/rpc';

export type WorkspaceBaseMode = 'scratch' | 'incremental';
export type WorkspaceBasePreset = 'yolo11n' | 'yolo11s';
export type WorkspaceDevice = NonNullable<TrainStartOptions['device']>;

export interface WorkspaceModelRow {
  readonly name: string;
  readonly detail: YoloModelDetail | null;
  readonly visual: boolean;
}

export function useWorkspaceData(open: boolean) {
  const [selectedSources, setSelectedSources] = useState<string[]>([]);
  const [selectedClasses, setSelectedClasses] = useState<string[]>([]);
  const { preview, loading, previewError, reload } = useDatasetPreview(open, (result: DatasetPreview) => {
    setSelectedSources((result.sources ?? []).map((source) => source.workflow));
    setSelectedClasses(result.classes.map((item) => item.label));
  });

  const [modelRows, setModelRows] = useState<WorkspaceModelRow[]>([]);
  const [currentModel, setCurrentModel] = useState('');
  const [currentDetail, setCurrentDetail] = useState<YoloModelDetail | null>(null);

  const [baseMode, setBaseMode] = useState<WorkspaceBaseMode>('scratch');
  const [base, setBase] = useState<WorkspaceBasePreset>('yolo11n');
  const [incrementalModel, setIncrementalModel] = useState('');
  const [epochs, setEpochs] = useState(30);
  const [imgsz, setImgsz] = useState(640);
  const [device, setDevice] = useState<WorkspaceDevice>('auto');
  const [name, setName] = useState('');

  const applyModels = useCallback((result: YoloModelsPayload): void => {
    const details = result.details ?? {};
    setCurrentModel(result.model);
    setCurrentDetail(details[result.model] ?? null);
    setModelRows(
      result.models.map((modelName) => {
        const detail = details[modelName] ?? null;
        const visual =
          (detail?.modelType ?? (modelName.includes('yoloe') ? 'yoloe' : 'detect')) === 'yoloe';
        return { name: modelName, detail, visual };
      }),
    );
    setIncrementalModel((current) => {
      if (current) {
        return current;
      }
      return result.models.find((modelName) => details[modelName]?.modelType === 'detect') ?? '';
    });
  }, []);

  const refreshModels = useCallback(async (): Promise<void> => {
    try {
      applyModels(await yoloModels());
    } catch {
      // 旧引擎没有模型接口：列表留空，训练仍可用预训练基座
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
    return () => {
      disposed = true;
    };
  }, [open, applyModels]);

  const detectRows = modelRows.filter((row) => !row.visual);
  const scopeImages = (preview?.sources ?? [])
    .filter((source) => selectedSources.includes(source.workflow))
    .reduce((sum, source) => sum + source.examples, 0);
  const scopeBoxes = (preview?.classes ?? [])
    .filter((item) => selectedClasses.includes(item.label))
    .reduce((sum, item) => sum + item.boxes, 0);
  const canTrain =
    selectedSources.length > 0 &&
    selectedClasses.length > 0 &&
    scopeImages >= 2 &&
    (baseMode === 'scratch' || incrementalModel.length > 0);

  const buildOptions = useCallback(
    (): TrainStartOptions => ({
      epochs,
      imgsz,
      device,
      classes: [...selectedClasses],
      sources: [...selectedSources],
      baseModel: baseMode === 'incremental' ? incrementalModel : base,
      ...(baseMode === 'scratch' ? { base } : {}),
      ...(name.trim() ? { name: name.trim() } : {}),
    }),
    [base, baseMode, device, epochs, imgsz, incrementalModel, name, selectedClasses, selectedSources],
  );

  const toggleSource = (workflow: string): void =>
    setSelectedSources((current) =>
      current.includes(workflow) ? current.filter((item) => item !== workflow) : [...current, workflow],
    );
  const toggleClass = (label: string): void =>
    setSelectedClasses((current) =>
      current.includes(label) ? current.filter((item) => item !== label) : [...current, label],
    );

  return {
    preview,
    loading,
    previewError,
    reload,
    selectedSources,
    selectedClasses,
    scopeImages,
    scopeBoxes,
    canTrain,
    toggleSource,
    toggleClass,
    allSources: (all: boolean) =>
      setSelectedSources(all ? (preview?.sources ?? []).map((source) => source.workflow) : []),
    allClasses: (all: boolean) =>
      setSelectedClasses(all ? (preview?.classes ?? []).map((item) => item.label) : []),
    modelRows,
    detectRows,
    currentModel,
    currentDetail,
    visualModelName: modelRows.find((row) => row.visual)?.name ?? 'yoloe-11s-seg.pt',
    refreshModels,
    baseMode,
    setBaseMode,
    base,
    setBase,
    incrementalModel,
    setIncrementalModel,
    epochs,
    setEpochs,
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
