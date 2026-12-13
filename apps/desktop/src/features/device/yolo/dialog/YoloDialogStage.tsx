/** 弹窗左栏：画面舞台 + 播放工具条 + 录制/时间轴面板（从 YoloRecognizerDialog 拆出，JSX 原样）。 */
import { useState, type ReactNode } from 'react';
import { MousePointer, SquareDashed, Hand, Eye, EyeOff, Trash2, FolderOpen, Keyboard } from 'lucide-react';

import { RAIL_ICON, RailButton, RailDivider } from '@/features/device/controls/RailButton';
import { YoloPlaybackToolbar, YoloRecordingPanel } from '@/features/device/yolo/YoloMediaPanels';
import { YoloVideoStage } from '@/features/device/yolo/YoloVideoStage';
import { VisionAnnotationTool } from './VisionAnnotationTool';
import { VisionAnnotationPanel } from './VisionAnnotationPanel';
import { matchesAnnotationFrame } from './frame-identity';
import type { YoloDialogModel } from '@/features/device/yolo/dialog/use-yolo-dialog';

export function YoloDialogStage({
  dialog,
  deviceId,
  standalone = false,
  yoloeSettings,
}: {
  readonly dialog: YoloDialogModel;
  readonly deviceId: string;
  readonly standalone?: boolean;
  /** 本地 YOLOE 的检测参数：放进 AI 标注对话框里切换，不占右栏类别。 */
  readonly yoloeSettings?: ReactNode;
}): ReactNode {
  const {
    frameAreaRef,
    boxRef,
    fitBox,
    displayUrl,
    marks,
    roi,
    preview,
    previewDevice,
    running,
    inputMode,
    isEditMode,
    dragging,
    resW,
    resH,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    captureSnapshot,
    recording,
    following,
    playing,
    cursor,
    timelineIndices,
    playbackFps,
    handleSeek,
    setPlaying,
    setFollowing,
    setPreview,
    loadHistory,
    setPlaybackFps,
    recordSeconds,
    takes,
    activeTakeId,
    taking,
    liveTake,
    media,
    liveFrameMode,
    toggleRecording,
    switchInputMode,
    selectTake,
    removeTake,
  } = dialog;

  const [selectedTool, setTool] = useState<'select' | 'draw' | null>(null);
  const tool = dialog.sampleCapture
    ? 'draw'
    : (selectedTool ?? (dialog.editorMode === 'dataset' && dialog.selectedMarkId ? 'select' : null));
  const [showMarks, setShowMarks] = useState(true);
  const showVision = dialog.visionPanelOpen;
  const setShowVision = dialog.setVisionPanelOpen;
  const [openMenu, setOpenMenu] = useState<'project' | 'help' | null>(null);
  const showProject = openMenu === 'project';
  const showHelp = openMenu === 'help';
  const busy = running || recording || playing || dialog.assistBusy || dialog.projectBusy;
  const visibleMarks =
    dialog.purpose === 'annotate'
      ? [
          ...marks
            .filter((mark) => mark.enabled && matchesAnnotationFrame(mark, dialog.snapshot))
            .map((mark) => ({ ...mark, sample: mark.sample !== false })),
          ...(!running && !recording && !dialog.assistBusy ? dialog.candidateMarks : []),
        ]
      : marks;
  const hasSelected = visibleMarks.some((mark) => mark.id === dialog.selectedMarkId);
  const tools = [
    ...(standalone
      ? [
          {
            label: '控制',
            title: '直接操作设备（scrcpy 输入）',
            icon: Hand,
            active: inputMode === 'control',
            action: () => switchInputMode('control'),
          },
        ]
      : []),
    {
      label: '选择',
      title: '选择并编辑已有标注框',
      icon: MousePointer,
      active: inputMode === 'mark' && tool === 'select',
      action: () => {
        switchInputMode('mark');
        setTool('select');
      },
    },
    {
      label: '矩形',
      title: dialog.editorMode === 'dataset' ? '拖动画面创建矩形标注' : '拖动画面创建样本',
      icon: SquareDashed,
      active: inputMode === 'mark' && tool === 'draw' && !dialog.sampleCapture,
      action: () => {
        switchInputMode('mark');
        setTool('draw');
      },
    },
  ];
  const togglePlay = (): void => {
    dialog.clearPlaybackRange();
    setFollowing(false);
    if (playing) {
      setPlaying(false);
    } else if (timelineIndices.length > 1) {
      if (cursor >= timelineIndices.length - 1) handleSeek(0);
      setPlaying(true);
    }
  };
  return (
    <div className="relative flex h-full min-h-0 min-w-0 overflow-hidden">
      {dialog.editorMode === 'dataset' || standalone ? (
        <aside
          aria-label="标注工具"
          className="flex w-9 shrink-0 flex-col items-center gap-1 overflow-y-auto border-r border-line bg-panel py-1.5"
        >
          {tools.map(({ label: labelKey, title, icon: Icon, active, action }) => (
            <RailButton
              key={labelKey}
              label={title}
              active={active}
              disabled={running || playing || dialog.assistBusy || dialog.projectBusy}
              onClick={() => {
                setShowMarks(true);
                action();
              }}
            >
              <Icon className={RAIL_ICON} strokeWidth={1.75} />
            </RailButton>
          ))}
          {dialog.editorMode === 'dataset' ? (
            <VisionAnnotationTool
              active={showVision}
              onClick={() => {
                if (showVision) dialog.stopVision();
                setShowVision((value) => !value);
              }}
            />
          ) : null}
          <RailDivider />
          <RailButton
            label={showMarks ? '隐藏画面标注' : '显示画面标注'}
            title="仅控制画面显隐，不改变样本启用状态"
            aria-pressed={showMarks}
            onClick={() => setShowMarks((value) => !value)}
          >
            {showMarks ? (
              <Eye className={RAIL_ICON} strokeWidth={1.75} />
            ) : (
              <EyeOff className={RAIL_ICON} strokeWidth={1.75} />
            )}
          </RailButton>
          <RailButton
            label="删除选中标注"
            title="删除选中标注（Delete）"
            tone="danger"
            disabled={busy || !hasSelected}
            onClick={() => {
              if (dialog.selectedMarkId) dialog.deleteReviewMark(dialog.selectedMarkId);
            }}
          >
            <Trash2 className={RAIL_ICON} strokeWidth={1.75} />
          </RailButton>
          <div className="mt-auto" />
          {dialog.editorMode === 'dataset' ? (
            <RailButton
              label="本地标注项目"
              title="保存或重新打开本地标注项目"
              active={showProject}
              onClick={() => setOpenMenu((value) => (value === 'project' ? null : 'project'))}
            >
              <FolderOpen className={RAIL_ICON} strokeWidth={1.75} />
            </RailButton>
          ) : null}
          <RailButton
            label="标注快捷键说明"
            title="显示快捷键说明"
            active={showHelp}
            onClick={() => setOpenMenu((value) => (value === 'help' ? null : 'help'))}
          >
            <Keyboard className={RAIL_ICON} strokeWidth={1.75} />
          </RailButton>
        </aside>
      ) : null}
      {showVision && dialog.purpose === 'annotate' ? (
        <VisionAnnotationPanel
          messages={dialog.visionMessages}
          progress={dialog.visionProgress}
          goal={dialog.visionGoal}
          awaitingAnswer={dialog.visionAwaitingAnswer}
          choices={dialog.visionChoices}
          busy={dialog.visionBusy}
          canSend={dialog.visionCanRun && !dialog.projectBusy}
          error={dialog.visionError}
          count={dialog.currentAssistCount}
          onSend={(text) => {
            setShowMarks(true);
            return dialog.sendVision(text);
          }}
          onStop={dialog.stopVision}
          onRetry={dialog.retryVision}
          onNewSession={dialog.newVisionSession}
          onClose={() => {
            dialog.stopVision();
            setShowVision(false);
          }}
          onAdopt={dialog.adoptVision}
          autoNext={dialog.visionAutoNext}
          onAutoNextChange={dialog.setVisionAutoNext}
          concurrency={dialog.visionConcurrency}
          onConcurrencyChange={dialog.setVisionConcurrency}
          engine={dialog.visionEngine}
          yoloeSettings={dialog.editorMode === 'dataset' ? yoloeSettings : undefined}
          onEngineChange={dialog.setVisionEngine}
          yoloeAvailable={dialog.visionYoloeAvailable}
          yoloeWarming={dialog.assistWarming}
          onRunAssist={
            dialog.editorMode === 'dataset'
              ? () => {
                  void dialog.runAssist();
                }
              : undefined
          }
          onStopAssist={dialog.editorMode === 'dataset' ? dialog.stopAssist : undefined}
          canRunAssist={dialog.editorMode === 'dataset' && dialog.annotationCanRun}
          canDetect={dialog.editorMode === 'dataset' && dialog.canDetectFrame}
          detectDisabledReason={dialog.detectReason}
          annotateDisabledReason={dialog.annotateReason}
          yoloeLoadFailed={Boolean(dialog.assistWarmError)}
          assistBusy={dialog.editorMode === 'dataset' && dialog.assistBusy}
          detecting={dialog.editorMode === 'dataset' && running}
          detectPending={dialog.editorMode === 'dataset' && dialog.detectPending}
          onToggleDetect={dialog.editorMode === 'dataset' ? dialog.toggleFrameDetection : undefined}
          hasNext={dialog.visionHasNext}
          frameIndex={dialog.visionFrameIndex}
        />
      ) : null}
      <div
        data-testid="yolo-workspace"
        className="relative flex min-h-[320px] min-w-0 flex-1 flex-col overflow-hidden bg-panel lg:min-h-0"
      >
        {dialog.localError ? (
          <div
            role="alert"
            className="absolute left-1/2 top-2 z-40 flex max-w-[min(92%,460px)] -translate-x-1/2 items-start gap-2 rounded-sm border border-failed/50 bg-panel/95 px-2.5 py-1.5 text-badge text-failed shadow-lg"
          >
            <span className="min-w-0 flex-1 break-words">{dialog.localError}</span>
            <button
              type="button"
              aria-label="关闭错误提示"
              onClick={() => dialog.clearLocalError()}
              className="shrink-0 rounded-sm px-1 text-dim hover:text-fg"
            >
              ×
            </button>
          </div>
        ) : null}
        {showHelp ? (
          <div
            role="status"
            className="absolute bottom-2 left-14 z-30 border border-line bg-panel p-2 text-badge text-dim shadow-lg"
          >
            选择：拖动框移动，四角缩放 · Delete 删除 · Esc 取消选中 · 时间轴滚轮左右浏览
          </div>
        ) : null}
        <div data-testid="yolo-screen-panel" className="@container flex min-h-0 min-w-0 flex-1 flex-col bg-canvas">
          <YoloVideoStage
            showFloatingEditor
            deviceId={deviceId}
            live={liveFrameMode}
            classes={[dialog.markLabel, ...dialog.marks.map((mark) => mark.label)].filter(Boolean)}
            colorForClass={dialog.colorForClass}
            frameAreaRef={frameAreaRef}
            boxRef={boxRef}
            fitBox={fitBox}
            displayUrl={displayUrl}
            marks={showMarks ? visibleMarks : []}
            selectedMarkId={dialog.selectedMarkId}
            editingDisabled={recording || playing || dialog.assistBusy}
            onSelectMark={dialog.setSelectedMarkId}
            onUpdateMark={dialog.updateReviewMark}
            onDeleteMark={dialog.deleteReviewMark}
            onMarkLabelChange={dialog.renameReviewMark}
            roi={roi}
            // 单帧检测（video 源）的结果要留在画面上；只有实时检测时才让审核候选接管。
            preview={
              !showMarks || (!running && !recording && dialog.detectionSource !== 'video' && dialog.assistResult)
                ? null
                : preview
            }
            previewDevice={previewDevice}
            running={running}
            inputMode={inputMode}
            tool={tool}
            isEditMode={isEditMode}
            dragging={dragging}
            resW={resW}
            resH={resH}
            onPointerDown={(event) => {
              if (inputMode === 'mark' && tool !== 'draw') {
                dialog.setSelectedMarkId(null);
                return;
              }
              // 画新框时不再保留上一个框的选中样式（否则高亮和手柄一直挂着）
              dialog.setSelectedMarkId(null);
              onPointerDown(event);
            }}
            onPointerMove={(event) => {
              if (inputMode !== 'mark' || tool === 'draw') onPointerMove(event);
            }}
            onPointerUp={(event) => {
              if (inputMode !== 'mark' || tool === 'draw') onPointerUp(event);
            }}
            onRetry={() => captureSnapshot()}
          />
          {dialog.purpose === 'annotate' ? (
            <YoloPlaybackToolbar
              running={running}
              recording={recording}
              following={following}
              playing={playing}
              cursor={cursor}
              total={timelineIndices.length}
              isEditMode={isEditMode}
              playbackFps={playbackFps}
              onSeek={handleSeek}
              onFollow={() => {
                setPlaying(false);
                if (!following) setPreview(null);
                setFollowing((value) => !value);
              }}
              onPlayTake={togglePlay}
              onRefresh={() => void loadHistory()}
              onPlaybackFpsChange={setPlaybackFps}
              onCopyMarksToNext={() => void dialog.copyMarksToNextFrame()}
            />
          ) : null}
        </div>

        {dialog.purpose === 'annotate' ? (
          <YoloRecordingPanel
            recording={recording}
            recordSeconds={recordSeconds}
            sampleEvery={dialog.sampleEvery}
            onSampleEveryChange={dialog.setSampleEvery}
            takes={takes}
            activeTakeId={activeTakeId}
            currentTake={taking}
            liveTake={liveTake}
            cursor={cursor}
            deviceId={deviceId}
            playbackFps={playbackFps}
            media={media}
            annotationMarks={dialog.marks}
            onSelectAnnotation={dialog.selectAnnotation}
            onDeleteFrames={(frames) => void dialog.deleteFrames(frames)}
            onPlayFrames={dialog.playSelectedFrames}
            onAnnotateFrames={(frames) => void dialog.runAssist(frames)}
            selectionBusy={
              running || playing || dialog.assistBusy || dialog.deduplicateBusy || dialog.projectBusy
            }
            deduplicateBusy={dialog.deduplicateBusy}
            onDeduplicate={(threshold) => void dialog.deduplicateFrames(threshold)}
            recordDisabled={!dialog.liveDeviceAvailable}
            onRecord={() => void toggleRecording()}
            onSelectTake={selectTake}
            onRemoveTake={removeTake}
            onSeek={handleSeek}
            playing={playing}
            onTogglePlay={recording ? undefined : togglePlay}
          />
        ) : null}
      </div>
      {showProject && dialog.purpose === 'annotate' ? (
        <section
          aria-label="本地标注项目"
          className="absolute bottom-2 left-14 z-30 flex w-80 flex-col gap-1.5 rounded-sm border border-line bg-panel p-2 shadow-lg"
        >
          <div className="flex items-center justify-between">
            <span className="text-badge text-fg">本地标注项目</span>
            <button
              type="button"
              aria-label="关闭本地项目面板"
              onClick={() => setOpenMenu(null)}
              className="h-5 px-1 text-badge text-dim hover:text-fg"
            >
              关闭
            </button>
          </div>
          <input
            aria-label="本地标注项目目录"
            placeholder="本地项目文件夹"
            value={dialog.projectPath}
            onChange={(event) => dialog.setProjectPath(event.target.value)}
            disabled={dialog.projectBusy}
            className="h-6 rounded-sm border border-line bg-canvas px-2 text-badge text-fg"
          />
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={dialog.projectBusy}
              onClick={() => void dialog.chooseProjectDirectory()}
              className="h-6 flex-1 rounded-sm border border-line text-badge text-dim hover:bg-raised disabled:opacity-40"
            >
              选择目录
            </button>
            <button
              type="button"
              disabled={busy || !dialog.projectPath.trim()}
              onClick={() => void dialog.openLocalProject()}
              className="h-6 flex-1 rounded-sm border border-line text-badge text-dim hover:bg-raised disabled:opacity-40"
            >
              打开项目
            </button>
            <button
              type="button"
              disabled={busy || !dialog.projectPath.trim()}
              onClick={() => void dialog.saveLocalProject()}
              className="h-6 flex-1 rounded-sm border border-brand/50 text-badge text-brand hover:bg-brand/10 disabled:opacity-40"
            >
              {dialog.projectBusy ? '处理中…' : '保存到本地'}
            </button>
          </div>
          <span role="status" className="text-[10px] leading-4 text-faint" title={dialog.projectMessage}>
            {dialog.projectMessage || '尚未保存的录像仍为临时数据，保存后才能跨重启恢复。'}
          </span>
        </section>
      ) : null}
    </div>
  );
}
