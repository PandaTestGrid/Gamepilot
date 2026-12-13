/**
 * AI 识别器编辑器的共享内容体：`useYoloDialog` + 画面舞台 + 设置台 + 底栏按钮。
 *
 * 两种外壳复用：
 *   - `YoloRecognizerDialog`（全屏 modal，保留给独立窗口/旧测试）；
 *   - `YoloRecognizerPane`（中间编辑器区面板，VSCode 风格）。
 * 数据集标注在独立的 `DatasetEditor`，不经过这里。
 */
import { useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';

import { YoloRuntimeCheck } from '@/features/device/yolo/YoloRuntimeCheck';
import { YoloSettingsPanel, type YoloSettingsPanelProps } from '@/features/device/yolo/YoloSettingsPanel';
import { YoloDialogFooter } from '@/features/device/yolo/dialog/YoloDialogFooter';
import { YoloDialogStage } from '@/features/device/yolo/dialog/YoloDialogStage';
import { useYoloDialog, type YoloDialogModel } from '@/features/device/yolo/dialog/use-yolo-dialog';
import { useYoloRuntime } from '@/features/device/yolo/dialog/use-yolo-runtime';
import { useDeviceStore } from '@/stores/device.store';

export function YoloRecognizerEditor({
  deviceId,
  editLabel = null,
  onClose,
  header,
  standalone = false,
}: {
  readonly deviceId: string;
  readonly editLabel?: string | null;
  readonly onClose: () => void;
  readonly header: (dialog: YoloDialogModel, tabs: ReactNode) => ReactNode;
  readonly standalone?: boolean;
}): ReactNode {
  const dialog = useYoloDialog({
    deviceId,
    open: true,
    editLabel,
    onClose,
    standalone,
  });
  const {
    marks,
    enabledMarks,
    enabledSamples,
    refsDirtyRef,
    setMarks,
    toggleMark,
    removeMark,
    isEditMode,
    label,
    setLabelOverride,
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
  const [settingsWidth, setSettingsWidth] = useState(272);
  const splitDragRef = useRef<{ startX: number; startWidth: number } | null>(null);

  // 运行时判定只针对已保存的识别器：标注数据集与未保存的新识别器都没有可轮询的 label。
  const annotationMode = dialog.purpose === 'annotate';
  const runtimeLabel = isEditMode ? editLabel : null;
  const runtimeConnected = useDeviceStore((state) =>
    state.devices.some((device) => device.id === deviceId && device.status === 'connected'),
  );
  const runtime = useYoloRuntime({
    deviceId,
    label: runtimeLabel,
    enabled: !annotationMode && runtimeConnected,
  });
  const canProbe = Boolean(runtimeLabel) && runtimeConnected && ready && !running;
  const probeFromSaved = (): void => {
    void runtime.probe().then((result) => {
      if (!result) return;
      // 试跑打的是当前帧：只有实时画面（且没在回放）时把框画上去，否则只显示计数。
      if (dialog.detectionSource !== 'live' || dialog.playing) return;
      dialog.setPreview({
        dets: result.dets,
        ms: result.ms,
        inferMs: result.inferMs,
        queueMs: result.queueMs,
        wallMs: result.ms,
        device: result.device,
        width: result.width,
        height: result.height,
      });
    });
  };

  const panelProps: YoloSettingsPanelProps = {
    deviceId,
    annotationMode,
    runtimeCheck: (
      <YoloRuntimeCheck
        label={runtimeLabel}
        live={runtime.live}
        liveError={runtimeConnected ? runtime.liveError : null}
        probing={runtime.probing}
        probeResult={runtime.probeResult}
        probeError={runtime.probeError}
        canProbe={canProbe}
        onProbe={probeFromSaved}
      />
    ),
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
    onAssistAutoNextChange: dialog.setAssistAutoNext,
    selectedMarkId: dialog.selectedMarkId,
    onJumpToMark: dialog.selectAnnotation,
    marks,
    enabledMarks,
    enabledSamples,
    refsDirtyRef,
    setMarks,
    toggleMark,
    removeMark,
    isEditMode,
    label,
    setLabelOverride,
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
      {header(dialog, null)}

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
            <YoloDialogStage dialog={dialog} deviceId={deviceId} standalone={standalone} />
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
            <div className="flex min-h-0 flex-1 [&>*]:flex-1">
              <YoloSettingsPanel {...panelProps} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
