/**
 * 「模型训练」数据集标注编辑器（独立外壳，布局与 AI 识别对话框一致）：
 * 左侧画布 + 回放、右侧「类别 / 资源库」、AI 标注面板。
 *
 * 只为模型训练服务，不与 AI 识别对话框共用外壳组件。
 */
import { useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';

import { YoloSettingsPanel, type YoloSettingsPanelProps } from '@/features/device/yolo/YoloSettingsPanel';
import { matchesAnnotationFrame } from '@/features/device/yolo/dialog/frame-identity';
import { DatasetResources } from '@/features/device/yolo/dialog/DatasetResources';
import { YoloDialogFooter } from '@/features/device/yolo/dialog/YoloDialogFooter';
import { YoloDialogStage } from '@/features/device/yolo/dialog/YoloDialogStage';
import { YoloeAssistPane } from '@/features/device/yolo/dialog/YoloeAssistPane';
import { useYoloDialog, type YoloDialogModel } from '@/features/device/yolo/dialog/use-yolo-dialog';
import type { DatasetEditorOptions } from '@/features/device/yolo/dialog/editor-mode';

export function DatasetEditor({
  deviceId,
  standalone = false,
  mediaSessionId,
  datasetId,
  datasetName,
  initialDatasetMarks,
  initialDatasetRecordings,
  onSaveDataset,
  onDatasetMarksChange,
  onClose,
  header,
}: DatasetEditorOptions & {
  readonly deviceId: string;
  readonly standalone?: boolean;
  readonly onClose: () => void;
  readonly header: (dialog: YoloDialogModel, tabs: ReactNode) => ReactNode;
}): ReactNode {
  const [datasetTab, setDatasetTab] = useState<'resources' | 'classes'>('classes');
  const dialog = useYoloDialog({
    deviceId,
    open: true,
    editLabel: null,
    onClose,
    standalone,
    editorMode: 'dataset',
    datasetId,
    mediaSessionId,
    datasetName,
    initialDatasetMarks,
    initialDatasetRecordings,
    onSaveDataset,
    onDatasetMarksChange,
  });
  const {
    marks,
    enabledMarks,
    refsDirtyRef,
    setMarks,
    toggleMark,
    removeMark,
    label,
    markLabel,
    setMarkLabel,
    setMarkClass,
    adoptDets,
    adoptableCount,
    autoAdopt,
    setAutoAdopt,
    conf,
    setConf,
    iou,
    setIou,
    imgsz,
    setImgsz,
    tile,
    setTile,
    tileSize,
    setTileSize,
    search,
    setSearch,
    roi,
    setRoi,
    snapshot,
    resW,
    resH,
    startRoi,
    inputMode,
    modelInfo,
    modelBusy,
    running,
    switchModel,
    addModel,
    deviceChip,
    modelNote,
    modelUnavailable,
    ready,
    status,
    installFromFile,
    checkingComponent,
    installing,
    loading,
    progress,
    stage,
    install,
    error,
    refresh,
    runtimeError,
    preview,
    previewDevice,
    toggleDetection,
    modelType,
    modelRegistered,
    modelDetail,
    loadModelInfo,
  } = dialog;
  const annotationMode = dialog.purpose === 'annotate';
  const [settingsWidth, setSettingsWidth] = useState(272);
  const splitDragRef = useRef<{ startX: number; startWidth: number } | null>(null);

  const panelProps: YoloSettingsPanelProps = {
    editorMode: 'dataset',
    currentFrameMarks: marks.filter(
      (mark) => mark.sample === false && matchesAnnotationFrame(mark, dialog.snapshot),
    ),
    annotationMode,
    saveActions: <YoloDialogFooter dialog={dialog} />,
    sampleCapture: dialog.sampleCapture,
    onToggleSampleCapture: dialog.toggleSampleCapture,
    onClearMarkSelection: () => dialog.setSelectedMarkId(null),
    textPrompts: dialog.textPrompts,
    detectionClasses: dialog.detectionClasses,
    onDetectionClassesChange: dialog.setDetectionClasses,
    detectionSource: dialog.detectionSource,
    onDetectionSourceChange: dialog.changeDetectionSource,
    videoDetectionAvailable: dialog.videoDetectionAvailable,
    assistModels: dialog.assistModels,
    assistModel: dialog.selectedAssistModel,
    onAssistModelChange: dialog.setAssistModel,
    assistBusy: dialog.assistBusy,
    visionPanelOpen: dialog.visionPanelOpen,
    assistCount: dialog.assistCount,
    assistAutoNext: dialog.assistAutoNext,
    assistWarming: dialog.assistWarming,
    assistWarmError: dialog.assistWarmError,
    onAssistAutoNextChange: dialog.setAssistAutoNext,
    onRunAssist: () => {
      if (dialog.assistBusy) dialog.stopAssist();
      else void dialog.runAssist();
    },
    onAdoptAssist: () => dialog.adoptAssist(),
    onAdoptAllAssist: () => dialog.adoptAssist(true),
    currentAssistCount: dialog.currentAssistCount,
    selectedMarkId: dialog.selectedMarkId,
    onJumpToMark: dialog.selectAnnotation,
    marks,
    enabledMarks,
    enabledSamples: dialog.enabledSamples,
    refsDirtyRef,
    setMarks,
    toggleMark,
    removeMark,
    isEditMode: dialog.isEditMode,
    label,
    setLabelOverride: dialog.setLabelOverride,
    markLabel,
    setMarkLabel,
    setMarkClass,
    adoptDets,
    adoptableCount,
    autoAdopt,
    setAutoAdopt,
    conf,
    setConf,
    iou,
    setIou,
    imgsz,
    setImgsz,
    tile,
    setTile,
    tileSize,
    setTileSize,
    search,
    setSearch,
    roi,
    setRoi,
    roiResolution: snapshot ? ([snapshot.width, snapshot.height] as const) : ([resW, resH] as const),
    onStartRoi: startRoi,
    roiModeActive: inputMode === 'roi',
    modelInfo,
    modelBusy,
    running,
    switchModel,
    addModel,
    deviceChip,
    modelNote,
    modelUnavailable,
    ready,
    status,
    installFromFile,
    checkingComponent,
    installing,
    loading,
    progress,
    stage,
    install,
    error,
    refresh,
    runtimeError,
    preview,
    previewDevice: previewDevice ?? '',
    toggleDetection,
    localError: dialog.localError,
    modelType,
    modelRegistered,
    modelDetail,
    onRefreshModels: () => void loadModelInfo(),
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-panel text-body">
      {header(
        dialog,
        null,
      )}

      <div
        id="ai-2d-workspace"
        role="tabpanel"
        aria-label="2D 工作区"
        className="flex min-h-0 flex-1 flex-col"
      >
        <div
          className="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto sm:grid-cols-[minmax(0,1fr)_1px_var(--ai-settings-width)] sm:overflow-hidden"
          style={{ '--ai-settings-width': `${settingsWidth}px` } as React.CSSProperties}
        >
          <div className="relative min-h-0 min-w-0 [&>*]:h-full">
            <YoloDialogStage
              dialog={dialog}
              deviceId={deviceId}
              standalone={standalone}
              yoloeSettings={
                dialog.visionEngine === 'yoloe' ? <YoloeAssistPane props={panelProps} /> : undefined
              }
            />
          </div>

          <div
            role="separator"
            aria-label="调整右栏宽度"
            aria-orientation="vertical"
            data-testid="ai-settings-resize"
            title="拖动改右栏宽度"
            className="relative z-10 hidden w-px shrink-0 cursor-col-resize bg-line transition-colors before:absolute before:inset-y-0 before:-left-[3px] before:-right-[3px] before:content-[''] hover:bg-brand sm:block"
            onPointerDown={(event: ReactPointerEvent<HTMLDivElement>) => {
              event.preventDefault();
              event.currentTarget.setPointerCapture(event.pointerId);
              splitDragRef.current = { startX: event.clientX, startWidth: settingsWidth };
            }}
            onPointerMove={(event: ReactPointerEvent<HTMLDivElement>) => {
              const drag = splitDragRef.current;
              if (!drag) return;
              const next = drag.startWidth - (event.clientX - drag.startX);
              setSettingsWidth(Math.min(560, Math.max(220, next)));
            }}
            onPointerUp={(event: ReactPointerEvent<HTMLDivElement>) => {
              splitDragRef.current = null;
              event.currentTarget.releasePointerCapture(event.pointerId);
            }}
          />

          <div className="flex min-h-0 min-w-0 flex-col overflow-hidden">
            <div
              role="tablist"
              aria-label="训练侧栏"
              className="flex h-8 shrink-0 items-stretch border-b border-line bg-panel"
            >
              {(['classes', 'resources'] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  role="tab"
                  aria-selected={datasetTab === tab}
                  aria-controls={`dataset-sidebar-${tab}`}
                  id={`dataset-tab-${tab}`}
                  onClick={() => setDatasetTab(tab)}
                  className={`flex-1 px-3 text-badge ${datasetTab === tab ? 'border-b border-brand text-fg' : 'text-dim hover:bg-raised'}`}
                >
                  {tab === 'resources' ? '资源库' : '类别'}
                </button>
              ))}
            </div>
            <div
              id="dataset-sidebar-resources"
              role="tabpanel"
              aria-labelledby="dataset-tab-resources"
              hidden={datasetTab !== 'resources'}
              className={datasetTab === 'resources' ? 'flex min-h-0 flex-1 [&>*]:flex-1' : 'hidden'}
            >
              <DatasetResources dialog={dialog} />
            </div>
            <div
              id="dataset-sidebar-classes"
              role="tabpanel"
              aria-labelledby="dataset-tab-classes"
              hidden={datasetTab !== 'classes'}
              className={datasetTab !== 'classes' ? 'hidden' : 'flex min-h-0 flex-1 [&>*]:flex-1'}
            >
              <YoloSettingsPanel {...panelProps} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
