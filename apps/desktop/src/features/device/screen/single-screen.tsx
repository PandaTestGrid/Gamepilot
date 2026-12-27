/**
 * 单画面：真实画面 + 识别/OCR/触控反馈覆盖层 + 录制草稿。
 *
 * 手势判定与坐标换算全在 useScreenSurface（单画面与多开网格共用同一把尺子）；
 * 这里只管画，以及"录操作辅助"的互斥反馈。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';

import { DraftForm } from '@/features/device/record/DraftForm';
import { DraftSelectionBox, SelectionFrame } from '@/features/device/controls/SelectionBox';
import { type SurfaceGesture, useScreenSurface } from '@/features/device/screen/use-screen-surface';
import { useScreenSizeDiagnostics } from '@/features/device/screen/useScreenSizeDiagnostics';
import { useCameraKeyboard } from '@/lib/input/use-camera-keyboard';
import { useKeyboardJoystick } from '@/lib/input/use-keyboard-joystick';
import { canvasPointToPixels, canvasRectToPixels } from '@/lib/flow/canvas';
import { clickTargetMode } from '@/lib/flow/flow-click-params';
import { isNormRect } from '@/lib/flow/flow-click-region';
import { formatResolution } from '@/lib/format';
import { devLog } from '@/lib/rpc';
import {
  cancelRemoteCapture,
  completeRemoteCapture,
  useRemoteCaptureStore,
} from '@/lib/window/capture-bridge';
import type { GesturePoint } from '@/lib/input/touch-gesture';
import { simplifyTrack } from '@/lib/input/touch-gesture';
import { cn } from '@/lib/utils';
import { graphForDevice, useGraphStore } from '@/stores/graph.store';
import { useNavigationStore } from '@/stores/navigation.store';
import { useSessionStore } from '@/stores/session.store';
import { useUiStore } from '@/stores/ui.store';
import type { FlowStep } from '@/types';

import { feedbackPointStyle, screenCursorClass } from './cursor';
import { KeyboardJoystickOverlay } from './KeyboardJoystickOverlay';
import { DetectionOverlay, OcrOverlay, SwipeTrail } from './overlays';
import { CapturePausedBadge } from './CapturePausedBadge';
import { deviceControlHint } from '@/features/device/controls/device-control-hint';
import { CaptureRoiOverlay } from './CaptureRoiOverlay';
import { DryRunOverlay } from './DryRunOverlay';
import { AiScreenCursor } from './AiScreenCursor';
import { ScreenMarkupOverlay } from './ScreenMarkupOverlay';
import { useScreenPortalHostRef } from './screen-portal-host';

const EMPTY_FLOW_STEPS: readonly FlowStep[] = [];
/** 画面 img 加载日志最多打几条（首帧排查用，别刷屏） */
let imgLoadLogs = 0;
/**
 * 「录操作」时的触控辅助（不是控制反馈 —— 正常控制画面上必须干干净净）。
 *
 * 两种形态**互斥**，同一时刻只画一个：
 * - `tap`   —— 轻触：落点上一个小圆点 + 一圈从中心荡开的扩散环
 * - `swipe` —— 滑动：起点实心点 → 连线 → 终点空心圈 + 箭头，拖动中落点实时更新
 *
 * 只在 `recordActionMode` 为真时出现：这两样东西的用途是"看清这一段会被录成什么"，
 * 正常控制时它们只是糊在投屏上的杂物（用户明确要求过：正常控制一个辅助都不要）。
 *
 * 为什么强调互斥：曾经是"按下闪一个 + 抬手闪一个"，滑动时就成了**两个分开的点击**，
 * 用户看到的是"我点歪了两下"，而实际发生的是"从 A 滑到 B"。
 */
type TouchFeedbackDraft =
  | { readonly kind: 'tap'; readonly point: GesturePoint }
  | {
      readonly kind: 'swipe';
      readonly from: GesturePoint;
      readonly to: GesturePoint;
      /** 真实走过的点：≥3 点画折线（连续滑动），否则画起止直线 */
      readonly points?: readonly GesturePoint[];
    };

type TouchFeedback = TouchFeedbackDraft & { readonly id: number };

/** 辅助在画面上停留多久（ms）：和 `animate-touch-ping` 的时长一致，扩散环播完即收。 */
const FEEDBACK_TTL_MS = 520;
/** 录制滑动时轨迹多留一会儿（看得清自己拖了一条什么线）。 */
const SWIPE_TRAIL_TTL_MS = 1400;

export function SingleScreen({
  deviceId,
  deviceName,
  resolution,
  controls,
}: {
  deviceId: string;
  deviceName: string;
  resolution: readonly [number, number] | null;
  /** 画面下方帧信息栏右侧的导航控件（返回/桌面/最近任务）；与帧信息合并成一条。 */
  controls?: ReactNode;
}): ReactNode {
  const portalHostRef = useScreenPortalHostRef(deviceId);
  useKeyboardJoystick();
  useCameraKeyboard();
  const [mappingPanelHost, setMappingPanelHost] = useState<HTMLDivElement | null>(null);
  const frame = useSessionStore((state) => state.frames[deviceId]);
  const capturePaused = useSessionStore((state) => state.links[deviceId]?.capturePaused ?? false);
  const controlsReady = useSessionStore((state) => Boolean(state.ready[deviceId]));
  const recordMode = useUiStore((state) => state.recordMode);
  // 画面上的鼠标/指针操作按"控制"与"录操作"两个开关决定行为（开关按钮在画面下方的控制条里）
  const controlMode = useUiStore((state) => state.controlMode);
  const recordActionMode = useUiStore((state) => state.recordActionMode);
  const roiPickActive = useNavigationStore((state) => state.roiPickActive);
  const commitRoi = useNavigationStore((state) => state.commitRoi);
  const pendingFlowSwipeStepId = useUiStore((state) => state.pendingFlowSwipeStepId);
  const pendingFlowSwipeMode = useUiStore((state) => state.pendingFlowSwipeMode);
  const clearPendingFlowSwipeStep = useUiStore((state) => state.clearPendingFlowSwipeStep);
  const remoteRequest = useRemoteCaptureStore((state) =>
    state.request && state.request.deviceId === deviceId ? state.request : null,
  );
  const remoteSwipe = remoteRequest?.mode === 'swipe';
  const showSwipeRecordGuide = recordActionMode || Boolean(pendingFlowSwipeStepId) || remoteSwipe;
  const draft = useUiStore((state) => state.draft);
  // 触控反馈存的是**画面归一化坐标**，渲染时要换算成容器像素（否则有黑边时看起来是偏的）
  const [feedback, setFeedback] = useState<TouchFeedback | null>(null);
  /** 引导条上的实时轨迹点数（简化后）：拖的时候能看见"这一笔已经成线了"。 */
  const liveTrackPoints =
    feedback?.kind === 'swipe' && feedback.points ? simplifyTrack(feedback.points).length : 0;
  const feedbackSeq = useRef(0);
  const feedbackTimer = useRef<number | null>(null);
  /** 录制态的鼠标位置（十字准星读数） */
  const [pointer, setPointer] = useState<[number, number] | null>(null);

  /**
   * 画一次触控反馈（同一时刻只画一个）。
   *
   * 这里是"滑动被画成两个点击"那个 bug 的关键：反馈是**互斥**的两种形态，
   * 抬手时不能在终点再补一个波纹 —— 起点一个 + 终点一个，看起来就是点歪了两下。
   */
  const showFeedback = (next: TouchFeedbackDraft, ttlMs = FEEDBACK_TTL_MS): void => {
    feedbackSeq.current += 1;
    const id = feedbackSeq.current;
    const value: TouchFeedback = { ...next, id };
    if (feedbackTimer.current !== null) {
      window.clearTimeout(feedbackTimer.current);
    }
    setFeedback(value);
    feedbackTimer.current = window.setTimeout(() => {
      feedbackTimer.current = null;
      setFeedback((current) => (current?.id === id ? null : current));
    }, ttlMs);
  };

  /** 立刻收掉反馈（拖动开始时要把"按下那一下"的波纹抹掉，正常控制不给滑动留痕迹）。 */
  const clearFeedback = (): void => {
    if (feedbackTimer.current !== null) {
      window.clearTimeout(feedbackTimer.current);
      feedbackTimer.current = null;
    }
    setFeedback(null);
  };

  // 卸载时把定时器收掉：换设备/关面板后不该再有 setState
  useEffect(
    () => () => {
      if (feedbackTimer.current !== null) {
        window.clearTimeout(feedbackTimer.current);
      }
    },
    [],
  );

  /**
   * 画面上的辅助：**只有录操作 / 待录滑动时才画**，正常控制一个都不留。
   *
   * 手势本身（换算、限频、判定轻触/滑动、录成 click 还是 swipe）全在
   * `useScreenSurface` 里 —— 单画面与多开网格共用同一把尺子，这里只管画。
   */
  const onGesture = (gesture: SurfaceGesture): void => {
    const from: GesturePoint = [gesture.from[0], gesture.from[1]];
    const to: GesturePoint = [gesture.to[0], gesture.to[1]];
    if (gesture.phase === 'down') {
      // 按下先闪一下：手感反馈不等抬手（这一下是点还是滑，要拖出去才知道）
      if (showSwipeRecordGuide) {
        showFeedback({ kind: 'tap', point: to });
      }
      return;
    }
    const points = gesture.points.map(([x, y]): GesturePoint => [x, y]);
    if (gesture.phase === 'move') {
      if (!gesture.swipe) {
        return;
      }
      // 从"按一下"变成"拖出去"了：正常控制下把按下那个波纹收掉
      if (showSwipeRecordGuide) {
        showFeedback({ kind: 'swipe', from, to, points }, SWIPE_TRAIL_TTL_MS);
      } else {
        clearFeedback();
      }
      return;
    }
    // 抬手：画最终形态（轻触 = 落点标记，滑动 = 停在终点的轨迹，**不补第二个点击标记**）
    if (showSwipeRecordGuide) {
      showFeedback(
        gesture.swipe ? { kind: 'swipe', from, to, points } : { kind: 'tap', point: to },
        // 录连续滑动时轨迹留久一点：松手 0.5 秒就消失，人会以为"没录上轨迹"
        pendingFlowSwipeStepId ? SWIPE_TRAIL_TTL_MS : FEEDBACK_TTL_MS,
      );
    } else {
      clearFeedback();
    }
    devLog(
      `控制: 手势=${gesture.swipe ? '滑动' : '轻触'} (${from[0].toFixed(3)},${from[1].toFixed(3)})` +
        ` → (${to[0].toFixed(3)},${to[1].toFixed(3)})`,
    );
  };

  const {
    viewportRef: viewport,
    imgRef,
    imageBox,
    selection,
    selectionViewportRect,
    handlers,
  } = useScreenSurface({
    deviceId,
    // 单画面永远是"当前设备"，不存在点别人格子切设备的情况
    active: true,
    activeInGrid: true,
    frame,
    onActivate: () => {},
    onGesture,
    onHover: setPointer,
    ...(roiPickActive ? { onRegionPick: commitRoi } : {}),
    remoteCapture: remoteRequest
      ? { request: remoteRequest, onCapture: completeRemoteCapture }
      : null,
  });

  // 画面容器尺寸诊断：只在前几秒打几次，用来确认"容器真的被压成 0 高度"这类布局问题
  useScreenSizeDiagnostics(viewport);

  // 画面区域变化时记一条：确认控制坐标用的是"画出来的那块"，不是整个容器
  const lastBoxKey = useRef('');
  useEffect(() => {
    if (!imageBox) {
      return;
    }
    const key = `画面区域 ${Math.round(imageBox.left)},${Math.round(imageBox.top)} ${Math.round(imageBox.width)}x${Math.round(imageBox.height)}`;
    if (key !== lastBoxKey.current) {
      lastBoxKey.current = key;
      devLog(`${key}（黑边不参与控制）`);
    }
  }, [imageBox]);

  // 准星读数只在录制态渲染（`recordMode !== 'off'` 那一处），所以退出录制后不用清 state

  const selectedNodeId = useGraphStore((state) => state.selectedNodeId);
  const flowSteps = useGraphStore(
    (state) => graphForDevice(state, deviceId)?.flow?.steps ?? EMPTY_FLOW_STEPS,
  );
  const selectedClickRegion = useMemo(() => {
    if (!selectedNodeId) {
      return null;
    }
    const step = flowSteps.find((item) => item.id === selectedNodeId);
    if (!step || (step.type !== 'click' && step.type !== 'hold')) {
      return null;
    }
    if (clickTargetMode(step.params) !== 'region' || !isNormRect(step.params?.rect)) {
      return null;
    }
    return step.params.rect;
  }, [flowSteps, selectedNodeId]);

  const detections = frame?.detections ?? [];
  const recoverImage = useSessionStore((state) => state.recoverImage);
  const controlHint = controls ? deviceControlHint(controlsReady, controlMode, deviceName) : null;
  // 录制准星落在画面实际显示区域（有黑边时不能按整个容器画）
  const pointerPx = pointer ? canvasPointToPixels(imageBox, pointer) : null;

  return (
    <div className="mapping-workspace">
      <div className="mapping-workspace-layout">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div
          ref={viewport}
          data-screen-viewport
          data-screen-device={deviceId}
          tabIndex={0}
          aria-label={`${deviceName} ${capturePaused ? '画面暂停' : '实时控制画面'}`}
          {...handlers}
          data-testid="screen-viewport"
          data-capture-keep
          className={cn(
            'relative min-h-0 min-w-0 w-full flex-1 touch-none border border-line bg-[#0b0d12] outline-none focus-visible:-outline-offset-1 focus-visible:outline-1 focus-visible:outline-line',
            screenCursorClass(
              remoteRequest
                ? remoteRequest.mode === 'pick' || remoteRequest.mode === 'click-coord'
                  ? 'pick'
                  : remoteRequest.mode === 'swipe'
                    ? 'off'
                    : 'marquee'
                : recordMode,
              remoteRequest ? remoteRequest.mode === 'swipe' : controlMode,
              roiPickActive,
            ),
          )}
        >
          {' '}
          {frame ? (
            <img
              ref={imgRef}
              /*
               * `imageUrl` 为空串时**必须传 undefined**：React 收到 `src=""` 会告警
               * （空 src 会让浏览器把当前页面再下载一遍）。帧先到、blob URL 后到的那一瞬间就是这种状态。
               */
              src={frame.imageUrl || undefined}
              alt={`${deviceName} ${capturePaused ? '最后一帧' : '实时画面'}`}
              className="pointer-events-none absolute inset-0 h-full w-full object-contain"
              draggable={false}
              onLoad={(event) => {
                if (imgLoadLogs < 3) {
                  imgLoadLogs += 1;
                  const rect = event.currentTarget.getBoundingClientRect();
                  devLog(
                    `画面栏 img 加载成功 ${event.currentTarget.naturalWidth}x${event.currentTarget.naturalHeight}` +
                      ` 渲染尺寸 ${Math.round(rect.width)}x${Math.round(rect.height)}`,
                  );
                }
              }}
              onError={() => void recoverImage(deviceId)}
            />
          ) : !capturePaused && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 text-faint">
              <span className="text-body">
                {deviceName} · {formatResolution(resolution)}
              </span>
              <span className="text-badge">等待首帧…</span>
            </div>
          )}
          {capturePaused && <CapturePausedBadge />}
          <div
            ref={portalHostRef}
            data-screen-portal-host={deviceId}
            className="pointer-events-none absolute inset-0 z-30"
          />
          <KeyboardJoystickOverlay box={imageBox} panelHost={mappingPanelHost} />
          {/* 画面实际显示区域：黑边之外不响应控制，画条线让可点范围一目了然 */}
          {imageBox && controlMode && recordMode === 'off' && (
            <span
              className="pointer-events-none absolute border border-brand/30"
              style={{
                left: imageBox.left,
                top: imageBox.top,
                width: imageBox.width,
                height: imageBox.height,
              }}
            />
          )}
          {/* 录制滑动的引导条：点了录制之后**没有任何字**告诉用户该在哪拖，
          用户会以为按钮没反应（实际是左栏收着 / 不知道该拖画面）。这里有字、有取消。 */}
          {pendingFlowSwipeStepId && (
            <div
              data-testid="swipe-record-guide"
              className="pointer-events-none absolute inset-x-0 top-0 z-20 flex flex-col gap-0.5 border-b border-brand/40 bg-canvas/90 px-2 py-1"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-badge text-brand">
                  {pendingFlowSwipeMode === 'single'
                    ? '录制单次滑动：在画面上拖一下松手'
                    : '录制连续滑动：拖出轨迹，松手写入（按住 Shift = 直线）'}
                </span>
                <button
                  type="button"
                  data-testid="swipe-record-cancel"
                  // 指针事件得拦住：不拦的话按到按钮上等于在画面上按下了（会开始拖）
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={() => clearPendingFlowSwipeStep()}
                  className="pointer-events-auto nodrag nopan rounded-sm border border-line bg-canvas px-1.5 py-0.5 text-badge text-dim hover:border-brand/50 hover:text-fg"
                >
                  取消
                </button>
              </div>
              <span className="text-badge text-faint" data-testid="swipe-record-progress">
                {pendingFlowSwipeMode === 'single'
                  ? '只记起止点与时长（直线）；屏幕上那条线就是它，原来录过的轨迹会被清掉'
                  : liveTrackPoints >= 3
                    ? `正在记轨迹：${liveTrackPoints} 点（松手写入，屏幕上那条线就是它）`
                    : liveTrackPoints > 0
                      ? '拖着走：松手写入轨迹；按住 Shift = 起止直线，到终点停 0.2 秒再松手 = 记「按住」'
                      : '拖出轨迹 = 连续滑动；按住 Shift = 直线；到终点停 0.2 秒再松手 = 记「按住」'}
              </span>
            </div>
          )}
          {remoteRequest && (
            <div
              data-testid="remote-capture-guide"
              className="pointer-events-none absolute inset-x-0 top-0 z-20 flex items-center justify-between gap-2 border-b border-brand/40 bg-canvas/90 px-2 py-1"
            >
              <span className="text-badge text-brand">
                {remoteRequest.mode === 'swipe'
                  ? '录制滑动：在画面上拖动，松手写回工作流窗口'
                  : remoteRequest.mode === 'click-coord'
                    ? '点选点击坐标'
                    : remoteRequest.mode === 'click-region'
                      ? '框选点击范围'
                      : remoteRequest.mode === 'pick'
                        ? '点选录制区域'
                        : '框选录制区域'}
              </span>
              <button
                type="button"
                data-testid="remote-capture-cancel"
                onPointerDown={(event) => event.stopPropagation()}
                onMouseDown={(event) => event.stopPropagation()}
                onMouseUp={(event) => event.stopPropagation()}
                onClick={() => cancelRemoteCapture()}
                className="pointer-events-auto nodrag nopan rounded-sm border border-line bg-canvas px-1.5 py-0.5 text-badge text-dim hover:border-brand/50 hover:text-fg"
              >
                取消
              </button>
            </div>
          )}
          {/* 录操作辅助（两种形态互斥，**只有录操作时才画**；正常控制一个都不画）：
          轻触 = 落点上的小圆点 + 一圈从中心荡开的扩散环（抬手再播一次 = "这一下录进去了"）；
          滑动 = 起点实心点 → 连线 → 终点空心圈 + 箭头（"这一段会被录成 swipe"）。
          **滑动抬手时绝不补点击标记** —— 否则一次滑动会画出两个"点击" */}
          {feedback?.kind === 'tap' && (
            <span
              key={feedback.id}
              data-testid="touch-tap"
              className="pointer-events-none absolute animate-touch-fade"
              style={feedbackPointStyle(imageBox, feedback.point)}
            >
              {/* 扩散环：位移和缩放都在 keyframes 里（动画会盖掉 transform 工具类） */}
              <span className="absolute animate-touch-ping rounded-full border-2 border-brand size-7" />
              {/* 中心点：真正的落点。带一圈暗色描边，压在亮画面上也看得清 */}
              <span className="absolute -translate-x-1/2 -translate-y-1/2 rounded-full bg-brand ring-2 ring-canvas/55 size-[7px]" />
            </span>
          )}
          {feedback?.kind === 'swipe' && imageBox && (
            // 不给 key：拖动中每一步都在更新落点，重挂 SVG 是白扔性能（改属性就够）
            <SwipeTrail from={feedback.from} to={feedback.to} points={feedback.points} box={imageBox} />
          )}
          {/* 识别框：绿=投票已确认 / 橙=待确认；坐标是引擎给的归一化值。
          和 GridTile 共用 `DetectionOverlay`，避免两条分支各写一份、只修一边。 */}
          <CaptureRoiOverlay deviceId={deviceId} imageBox={imageBox} />
          {!capturePaused && <DetectionOverlay detections={detections} imageBox={imageBox} />}
          <DryRunOverlay deviceId={deviceId} imageBox={imageBox} />
          <AiScreenCursor deviceId={deviceId} imageBox={imageBox} />
          <ScreenMarkupOverlay deviceId={deviceId} imageBox={imageBox} />
          {/* 录制态 / 框选小地图：十字准星 + 归一化坐标读数 */}
          {(recordMode !== 'off' || roiPickActive || Boolean(remoteRequest)) && pointer && (
            <>
              <div
                className="pointer-events-none absolute w-px bg-brand/30"
                style={
                  pointerPx && imageBox
                    ? { left: pointerPx.left, top: imageBox.top, height: imageBox.height }
                    : { left: 0, top: 0, height: 0 }
                }
              />
              <div
                className="pointer-events-none absolute h-px bg-brand/30"
                style={
                  pointerPx && imageBox
                    ? { left: imageBox.left, top: pointerPx.top, width: imageBox.width }
                    : { left: 0, top: 0, width: 0 }
                }
              />
              <div className="pointer-events-none absolute top-1 left-1 rounded-sm bg-canvas/80 px-1.5 py-0.5 text-badge text-brand">
                ({pointer[0].toFixed(3)}, {pointer[1].toFixed(3)})
              </div>
            </>
          )}
          <OcrOverlay deviceId={deviceId} imageBox={imageBox} resolution={frame?.resolution ?? resolution} />
          {/* 框选进行中的选区 */}
          {selection && imageBox && (
            <SelectionFrame
              rectPx={canvasRectToPixels(imageBox, selection) ?? { left: 0, top: 0, width: 0, height: 0 }}
              label={`${selection[2].toFixed(3)} × ${selection[3].toFixed(3)}`}
            />
          )}
          {/* 待确认草稿：可拖动位置、四角改大小 */}
          {draft && imageBox && (!draft.deviceId || draft.deviceId === deviceId) && !selection && (
            <DraftSelectionBox imageBox={imageBox} draft={draft} />
          )}
          {selectedClickRegion && !selection && !draft?.rect && imageBox ? (
            <div
              data-testid="click-region-overlay"
              className="pointer-events-none absolute border-2 border-warn/90 bg-warn/10"
              style={
                canvasRectToPixels(imageBox, selectedClickRegion) ?? {
                  left: 0,
                  top: 0,
                  width: 0,
                  height: 0,
                }
              }
            >
              <span className="absolute -top-4 left-0 rounded-xs bg-warn/90 px-1 text-[10px] text-[#0b0d12]">
                随机点击范围
              </span>
            </div>
          ) : null}
          {draft && imageBox && (!draft.deviceId || draft.deviceId === deviceId) && !selection && (
            <DraftForm deviceId={deviceId} anchor={selectionViewportRect(draft.rect)} />
          )}
        </div>
        {/* 画面下方脚栏：帧信息与导航控件合并成一条，像多开瓦片的脚栏一样贴着画面。
            左：帧率 + 分辨率 + 运行态；右：返回/桌面/最近任务 + 控制提示。 */}
        {(controls || (frame && !capturePaused)) && (
          <div
            data-testid="screen-footer"
            className="@container grid h-5 shrink-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-x-2 border border-t-0 border-line bg-[#0b0d12] px-2 text-badge text-faint"
          >
            <div className="flex min-w-0 items-center overflow-hidden">
              {frame && !capturePaused ? (
                <span
                  data-testid="frame-overlay"
                  title={`帧 #${frame.index} · capture ${frame.captureMs}ms · fps ${frame.fps.toFixed(1)} · node=${frame.node ?? '-'} · tick=${frame.tick}`}
                  className="flex min-w-0 items-center gap-1.5"
                >
                  <span className={cn('shrink-0', frame.fps < 3 && 'text-failed')}>
                    fps {frame.fps.toFixed(1)} · {frame.resolution[0]}×{frame.resolution[1]}
                  </span>
                  <span className="hidden min-w-0 truncate @[620px]:inline">
                    node={frame.node ?? '-'} · tick={frame.tick}
                    {frame.pending ? ` · pending→${frame.pending}` : ''}
                  </span>
                </span>
              ) : null}
            </div>
            <div className="flex items-center justify-center">{controls}</div>
            <div className="flex min-w-0 items-center justify-end overflow-hidden">
              {controlHint ? (
                <span
                  data-testid="device-control-hint"
                  className={cn(
                    'hidden min-w-0 truncate text-badge @[560px]:inline',
                    controlHint.pending ? 'text-pending' : 'text-faint',
                  )}
                >
                  {controlHint.text}
                </span>
              ) : null}
            </div>
          </div>
        )}
        </div>
        <div ref={setMappingPanelHost} className="mapping-panel-host" />
      </div>
    </div>
  );
}
