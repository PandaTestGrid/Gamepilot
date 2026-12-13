/**
 * AI 识别器编辑器的共享内容体：`useYoloDialog` + 画面舞台 + 设置台 + 底栏按钮。
 *
 * 两种外壳复用：
 *   - `YoloRecognizerDialog`（全屏 modal，保留给独立窗口/旧测试）；
 *   - `YoloRecognizerPane`（中间编辑器区面板，VSCode 风格）。
 * 外壳只负责自己的标题栏（通过 `header` render prop 拿到 dialog 状态）。
 */
import type { ReactNode } from 'react';

import { YoloSettingsPanel } from '@/features/device/YoloSettingsPanel';
import { YoloDialogFooter } from '@/features/device/yolo-dialog/YoloDialogFooter';
import { YoloDialogStage } from '@/features/device/yolo-dialog/YoloDialogStage';
import {
  useYoloDialog,
  type YoloDialogModel,
} from '@/features/device/yolo-dialog/use-yolo-dialog';

export function YoloRecognizerEditor({
  deviceId,
  editLabel = null,
  onClose,
  header,
}: {
  readonly deviceId: string;
  readonly editLabel?: string | null;
  readonly onClose: () => void;
  readonly header: (dialog: YoloDialogModel) => ReactNode;
}): ReactNode {
  const dialog = useYoloDialog({ deviceId, open: true, editLabel, onClose });
  const {
    marks,
    enabledMarks,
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
    frame,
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
    modelDetail,
    loadModelInfo,
  } = dialog;
  const detectMode = modelType === 'detect';

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-panel text-body">
      {header(dialog)}

      <div className="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto lg:grid-cols-[minmax(0,1fr)_316px] lg:overflow-hidden">
        <div className="relative min-h-0 min-w-0 [&>*]:h-full">
          <YoloDialogStage dialog={dialog} />
          {detectMode ? (
            // detect（训练模型）没有语义标注能力：挡住画面上的标注交互，但保存识别器仍可用
            <div
              data-testid="yolo-detect-overlay"
              className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-1 bg-canvas/85 p-4 text-center text-badge text-dim"
            >
              <span className="text-fg">当前为训练模型（固定类别）</span>
              <span className="max-w-[340px] text-[10px] leading-snug text-faint">
                在右侧「识别器」里选择要识别的类别，然后点「开始实时检测」——不需要画示例框。
              </span>
              <span className="max-w-[340px] text-[10px] leading-snug text-faint">
                要换新目标请「训练新模型…」，或切到视觉提示模型用示例标注。
              </span>
            </div>
          ) : null}
        </div>

        <YoloSettingsPanel
          marks={marks}
          enabledMarks={enabledMarks}
          refsDirtyRef={refsDirtyRef}
          setMarks={setMarks}
          toggleMark={toggleMark}
          removeMark={removeMark}
          isEditMode={isEditMode}
          label={label}
          setLabelOverride={setLabelOverride}
          markLabel={markLabel}
          setMarkLabel={setMarkLabel}
          setMarkClass={setMarkClass}
          adoptDets={adoptDets}
          adoptableCount={adoptableCount}
          autoAdopt={autoAdopt}
          setAutoAdopt={setAutoAdopt}
          conf={conf}
          setConf={setConf}
          iou={iou}
          setIou={setIou}
          imgsz={imgsz}
          setImgsz={setImgsz}
          tile={tile}
          setTile={setTile}
          tileSize={tileSize}
          setTileSize={setTileSize}
          search={search}
          setSearch={setSearch}
          roi={roi}
          setRoi={setRoi}
          roiResolution={
            snapshot ? ([snapshot.width, snapshot.height] as const) : (frame?.resolution ?? null)
          }
          onStartRoi={startRoi}
          roiModeActive={inputMode === 'roi'}
          modelInfo={modelInfo}
          modelBusy={modelBusy}
          running={running}
          switchModel={switchModel}
          addModel={addModel}
          deviceChip={deviceChip}
          modelNote={modelNote}
          modelUnavailable={modelUnavailable}
          ready={ready}
          status={status}
          installFromFile={installFromFile}
          checkingComponent={checkingComponent}
          installing={installing}
          loading={loading}
          progress={progress}
          stage={stage}
          install={install}
          error={error}
          refresh={refresh}
          runtimeError={runtimeError}
          preview={preview}
          previewDevice={previewDevice ?? ''}
          toggleDetection={toggleDetection}
          modelType={modelType}
          modelDetail={modelDetail}
          onRefreshModels={() => void loadModelInfo()}
        />
      </div>

      <YoloDialogFooter dialog={dialog} onClose={onClose} />
    </div>
  );
}
