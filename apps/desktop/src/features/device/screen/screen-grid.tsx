/**
 * 多开网格：按真实可用宽高自动分列，每格一套「头栏 / 画面 / 脚栏」。
 *
 * 每格的导航键（返回/桌面/最近任务）放在该格自己的脚栏里——挂整片网格外面时看不出按的是哪台设备。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';

import { DraftForm } from '@/features/device/record/DraftForm';
import { DeviceControls } from '@/features/device/controls/DeviceControls';
import { DraftSelectionBox, SelectionFrame } from '@/features/device/controls/SelectionBox';
import { gridColumnsFor } from '@/features/device/controls/grid-columns';
import { useScreenSurface } from '@/features/device/screen/use-screen-surface';
import { StatusDot } from '@/layout/shell/PanelShell';
import { canvasRectToPixels } from '@/lib/flow/canvas';
import { deviceRunLabel } from '@/lib/flow/flow-run-attribution';
import { formatResolution } from '@/lib/format';
import { devLog } from '@/lib/rpc';
import { taskName } from '@/lib/workflow/task-name';
import { cn } from '@/lib/utils';
import { connectedDevices, useDeviceStore } from '@/stores/device.store';
import { useNavigationStore } from '@/stores/navigation.store';
import { useSessionStore } from '@/stores/session.store';
import { useUiStore } from '@/stores/ui.store';
import type { DeviceKind, RecordDraft } from '@/types';

import { CapturePausedBadge } from './CapturePausedBadge';
import { CaptureRoiOverlay } from './CaptureRoiOverlay';
import { KeyboardJoystickOverlay } from './KeyboardJoystickOverlay';
import { screenCursorClass } from './cursor';
import { DetectionOverlay, OcrOverlay } from './overlays';
import { DryRunOverlay } from './DryRunOverlay';
import { AiScreenCursor } from './AiScreenCursor';
import { useScreenPortalHostRef } from './screen-portal-host';

/** 上一次写"多开瓦片状态"的时间：那行带帧号，不限频就是每帧一条（见 ScreenGrid 里的注释） */
let lastGridSummary = '';
/** 上一次写"多开瓦片状态"的时间：那行带帧号，不限频就是每帧一条（见 ScreenGrid 里的注释） */
let lastGridLoggedAt = 0;

/** 多开瓦片状态日志的最小间隔：够看到变化，又不至于把日志滚没 */
const GRID_LOG_MIN_GAP_MS = 2000;

export function ScreenGrid({
  onMeasure,
}: {
  /** 把网格的真实可用宽高回传给面板头（「自动（N）」要显示同一个结果） */
  onMeasure: (box: { width: number; height: number }) => void;
}): ReactNode {
  const devices = useDeviceStore((state) => state.devices);
  const activeId = useDeviceStore((state) => state.activeId);
  const setActive = useDeviceStore((state) => state.setActive);
  const links = useSessionStore((state) => state.links);
  const connected = useMemo(() => connectedDevices(devices), [devices]);
  const gridRef = useRef<HTMLDivElement>(null);
  const gridColumnPreference = useUiStore((state) => state.gridColumns);
  const layout = useUiStore((state) => state.screenLayout);
  const [gridBox, setGridBox] = useState<{ width: number; height: number }>({ width: 0, height: 0 });

  /*
   * 列数按**真实可用宽度**算，而不是写死 `count >= 4 ? 2 : 1`。
   * 写死的那版会把两条竖屏手机排成一列：宽窗口里每台只在中间露一小块，左右全黑边。
   */
  useEffect(() => {
    const node = gridRef.current;
    if (!node) {
      return;
    }
    const measure = (): void => {
      setGridBox((current) =>
        current.width === node.clientWidth && current.height === node.clientHeight
          ? current
          : { width: node.clientWidth, height: node.clientHeight },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  // 面板头的「自动（N）」要和这里用同一份度量
  useEffect(() => {
    onMeasure(gridBox);
  }, [gridBox, onMeasure]);
  // 订阅派生数值而非 frames 整表：单帧更新只让对应的瓦片重绘，不带动整片网格。
  const widestAspect = useSessionStore((state) => {
    let widest = 0;
    for (const device of connected) {
      const resolution = state.frames[device.id]?.resolution ?? device.resolution;
      if (resolution && resolution[1] > 0) {
        widest = Math.max(widest, resolution[0] / resolution[1]);
      }
    }
    return widest > 0 ? widest : 9 / 16;
  });
  const columns = gridColumnsFor({
    width: gridBox.width,
    height: gridBox.height,
    count: connected.length,
    aspect: widestAspect,
    preference: gridColumnPreference,
  });
  // 这个订阅必须放在下面的早退**之前**：hooks 不能有条件地调用
  const draft = useUiStore((state) => state.draft);

  /*
   * 每块瓦片的帧状态：多开看不到画面时，先分清是"没帧"还是"有帧但没渲染"。
   *
   * **必须限频**：summary 里带帧号，等于每帧一条日志（~2.7KB/s）。日志文件默认只有 40KB，
   * 十几秒就被滚掉一份 —— 引擎崩溃的原因、stderr 的最后几行全跟着丢。
   * 现在是"变了才写，且最快 2 秒一条"：既看得到状态变化，也留得住历史。
   */
  useEffect(() => useSessionStore.subscribe((state, previous) => {
    if (state.frames === previous.frames) return;
    const summary = connected
      .map((device) => {
        const frame = state.frames[device.id];
        const urlKind = !frame?.imageUrl ? '空' : frame.imageUrl.startsWith('blob:') ? 'blob' : 'data';
        return `${device.name}=#${frame?.index ?? '-'}/${urlKind}/${frame ? frame.fps.toFixed(0) : '0'}fps`;
      })
      .join(' ');
    const now = Date.now();
    if (summary && summary !== lastGridSummary && now - lastGridLoggedAt >= GRID_LOG_MIN_GAP_MS) {
      lastGridSummary = summary;
      lastGridLoggedAt = now;
      devLog(`多开瓦片状态: ${summary}`);
    }
  }), [connected]);

  // 网格尺寸诊断：多开"看不到画面"时，先看容器和瓦片有没有高度（曾经塌成 0）
  useEffect(() => {
    const node = gridRef.current;
    if (!node) {
      return;
    }
    const tile = node.firstElementChild as HTMLElement | null;
    devLog(
      `多开网格: ${connected.length} 台 容器 ${node.clientWidth}x${node.clientHeight} 首瓦片 ${tile?.clientWidth ?? 0}x${tile?.clientHeight ?? 0}`,
    );
  }, [connected.length, columns]);

  if (connected.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-1 text-badge text-faint">
        <span>多开网格里还没有设备</span>
        <span>先在设备面板连接一台（0 台设备时没有画面可显示）</span>
      </div>
    );
  }

  // 草稿归属的设备这一屏里还有没有它的格子（掉线时没有 → 浮层要兜底，否则草稿摸不到）
  const draftHasTile = Boolean(draft?.deviceId && connected.some((item) => item.id === draft.deviceId));

  /** 一格的完整渲染（宫格 / 演讲者主画面共用）。 */
  const tileFor = (device: (typeof connected)[number]): ReactNode => (
    <GridTile
      key={device.id}
      deviceId={device.id}
      name={device.name}
      kind={device.kind}
      resolution={device.resolution}
      link={links[device.id]}
      active={device.id === activeId}
      activeInGrid={connected.some((item) => item.id === activeId)}
      onActivate={() => setActive(device.id)}
      draft={draft?.deviceId === device.id ? draft : null}
    />
  );

  // 非宫格布局：当前设备大画面 + 其它设备的缩略图条（点缩略图切过去）
  const mainDevice = connected.find((item) => item.id === activeId) ?? connected[0];
  if (layout !== 'grid' && mainDevice) {
    const others = connected.filter((item) => item.id !== mainDevice.id);
    const strip = (
      <div className={cn('flex shrink-0 gap-1 overflow-auto', layout === 'side' ? 'w-36 flex-col' : 'h-20')}>
        {others.map((device) => (
          <MiniTile
            key={device.id}
            testId={`mini-tile-${device.id}`}
            deviceId={device.id}
            name={device.name}
            active={device.id === activeId}
            onActivate={() => setActive(device.id)}
            vertical={layout === 'side'}
          />
        ))}
      </div>
    );
    return (
      <>
        <div
          ref={gridRef}
          data-testid={`screen-layout-${layout}`}
          className={cn('flex h-full min-h-0 min-w-0 flex-1 gap-1', layout === 'side' ? 'flex-row' : 'flex-col')}
        >
          {(layout === 'top' || layout === 'side') && others.length > 0 && strip}
          <div data-testid="screen-layout-main" className="flex min-h-0 min-w-0 flex-1 [&>div]:min-w-0 [&>div]:flex-1">
            {tileFor(mainDevice)}
          </div>
          {layout === 'speaker' && others.length > 0 && strip}
        </div>
        {draft && !draftHasTile && <DraftForm deviceId={draft.deviceId ?? activeId} />}
      </>
    );
  }

  return (
    <>
      {/*
        行高给**下限 132px**：头/脚栏都是 shrink-0，
        `minmax(0, 1fr)` 在面板矮的时候会把画面压到接近 0（"多开看不到画面"的第二形态）。
        放不下就让它自己滚（overflow-auto），宁可滚动也不要压没画面。
      */}

      <div
        ref={gridRef}
        data-testid="screen-grid"
        className="grid min-h-0 flex-1 gap-1 overflow-auto"
        style={{
          gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
          gridAutoRows: 'minmax(132px, 1fr)',
          gridTemplateRows: `repeat(${Math.ceil(connected.length / columns)}, minmax(132px, 1fr))`,
        }}
      >
        {connected.map((device) => (
          <GridTile
            key={device.id}
            deviceId={device.id}
            name={device.name}
            kind={device.kind}
            resolution={device.resolution}
            link={links[device.id]}
            active={device.id === activeId}
            activeInGrid={connected.some((item) => item.id === activeId)}
            onActivate={() => setActive(device.id)}
            draft={draft?.deviceId === device.id ? draft : null}
          />
        ))}
      </div>

      {/* 草稿归属的设备掉线了（这一屏里没有它的格子）：浮层兜底挂在面板上，
          保证"确定并写入状态图"始终有且只有一个入口，草稿不会卡在 store 里 */}
      {draft && !draftHasTile && <DraftForm deviceId={draft.deviceId ?? activeId} />}
    </>
  );
}

/**
 * 多开里的一格：**头栏 / 脚栏只切设备**，中间的画面区才是"操作这台设备"的地方
 * （坐标换算与录制逻辑和单画面共用 `useScreenSurface`）。
 *
 * 为什么按键条（返回/桌面/最近任务）挂在**这一格里面**：挂整片网格外面时，
 * 看不出按的是哪台设备、离画面也远（用户反馈）。
 */
function GridTile({
  deviceId,
  name,
  kind,
  resolution,
  link,
  active,
  activeInGrid,
  onActivate,
  draft,
}: {
  deviceId: string;
  name: string;
  kind: DeviceKind;
  resolution: readonly [number, number] | null;
  link: { channel: string; note: string; capturePaused?: boolean } | undefined;
  active: boolean;
  activeInGrid: boolean;
  onActivate: () => void;
  draft: RecordDraft | null;
}): ReactNode {
  const frame = useSessionStore((state) => state.frames[deviceId]);
  const capturePaused = link?.capturePaused === true;
  const portalHostRef = useScreenPortalHostRef(deviceId);
  const roiPickActive = useNavigationStore((state) => state.roiPickActive);
  const commitRoi = useNavigationStore((state) => state.commitRoi);
  const { viewportRef, imgRef, imageBox, selection, selectionViewportRect, handlers } = useScreenSurface({
    deviceId,
    active,
    activeInGrid,
    frame,
    onActivate,
    ...(roiPickActive ? { onRegionPick: commitRoi } : {}),
  });
  const recoverImage = useSessionStore((state) => state.recoverImage);
  const liveRoots = useSessionStore((state) => state.runningWorkflowRoots[deviceId]);
  const recordMode = useUiStore((state) => state.recordMode);
  const controlMode = useUiStore((state) => state.controlMode);
  const liveName = deviceRunLabel((liveRoots ?? []).map(taskName));

  return (
    <div
      data-testid={`grid-tile-${deviceId}`}
      // `@container`：按键条的文字在窄格子里要收成图标（`@[210px]:inline`）
      className={cn(
        '@container relative flex min-h-0 flex-col items-stretch border bg-[#0b0d12]',
        active ? 'border-brand' : 'border-line',
      )}
    >
      <button
        type="button"
        data-testid={`grid-head-${deviceId}`}
        onClick={onActivate}
        className="flex h-6 shrink-0 items-center gap-2 border-b border-line bg-panel px-2 text-left"
      >
        <StatusDot tone="confirmed" />
        <span className={cn('min-w-0 truncate text-body', liveName && 'text-brand')}>{name}</span>
        <span className="flex-1" />
        {liveName ? (
          <span
            className="max-w-[5rem] shrink-0 truncate text-badge text-brand"
            title={`运行中 · ${liveName}`}
          >
            {liveName}
          </span>
        ) : null}
      </button>

      <div
        ref={viewportRef}
        data-testid={`grid-screen-${deviceId}`}
        data-screen-viewport
        data-screen-device={deviceId}
        tabIndex={0}
        aria-label={`${name} ${capturePaused ? '画面暂停' : '实时控制画面'}`}
        data-capture-keep
        {...handlers}
        className={cn(
          'relative flex min-h-0 w-full flex-1 touch-none items-center justify-center overflow-hidden outline-none focus-visible:-outline-offset-1 focus-visible:outline-1 focus-visible:outline-line',
          capturePaused ? 'cursor-default' : screenCursorClass(recordMode, controlMode, roiPickActive),
        )}
      >
        {' '}
        {frame ? (
          <img
            ref={imgRef}
            // 空串会给 React 告警（浏览器会把当前页面当成图片地址再拉一遍），传 undefined
            src={frame.imageUrl || undefined}
            alt={`${name} ${capturePaused ? '最后一帧' : '画面'}`}
            className="pointer-events-none absolute inset-0 h-full w-full object-contain"
            draggable={false}
            onError={() => {
              devLog(`多开瓦片 ${deviceId} img 加载失败 url=${frame.imageUrl.slice(0, 24) || '(空)'}`);
              void recoverImage(deviceId);
            }}
          />
        ) : !capturePaused && (
          <span className="flex flex-col items-center gap-1 text-badge text-faint">
            <span>{name} · 等待首帧…</span>
            <span>通道 {link ? link.channel : '-'} · 若一直如此看顶部红条</span>
          </span>
        )}
        {capturePaused && <CapturePausedBadge />}
        <div
          ref={portalHostRef}
          data-screen-portal-host={deviceId}
          className="pointer-events-none absolute inset-0 z-30"
        />
        {active && <KeyboardJoystickOverlay box={imageBox} />}
        <CaptureRoiOverlay deviceId={deviceId} imageBox={imageBox} />
        {!capturePaused && <DetectionOverlay detections={frame?.detections ?? []} imageBox={imageBox} />}
        <DryRunOverlay deviceId={deviceId} imageBox={imageBox} />
        <AiScreenCursor deviceId={deviceId} imageBox={imageBox} />
        <OcrOverlay
          deviceId={deviceId}
          imageBox={imageBox}
          resolution={frame?.resolution ?? resolution}
          onActivate={onActivate}
        />
        {/* 框选进行中的选区：和单画面同一套换算（黑边不进选区） */}
        {selection && imageBox && (
          <SelectionFrame
            rectPx={canvasRectToPixels(imageBox, selection) ?? { left: 0, top: 0, width: 0, height: 0 }}
            label={`${selection[2].toFixed(3)} × ${selection[3].toFixed(3)}`}
          />
        )}
        {/* 待确认草稿：可拖动位置、四角改大小 */}
        {draft && imageBox && !selection && <DraftSelectionBox imageBox={imageBox} draft={draft} />}
        {/* 录制草稿表单：只画在**草稿归属的那一格**里（切到别的格子看一眼也不搬家） */}
        {draft && !selection && <DraftForm deviceId={deviceId} anchor={selectionViewportRect(draft.rect)} />}
      </div>

      <div
        data-testid={`grid-foot-${deviceId}`}
        onClick={onActivate}
        className="grid h-5 shrink-0 cursor-pointer grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center border-t border-line px-2 text-badge text-faint"
      >
        <span>{formatResolution(resolution)}</span>
        {/* 每格自己的导航键：点本格下方的返回/桌面/最近任务只作用于这台设备 */}
        <span className="flex items-center justify-center">
          <DeviceControls variant="strip" deviceId={deviceId} deviceName={name} kind={kind} />
        </span>
        {/* 帧号留着（排查"画面不动"要看它）；帧率只出现在底栏与单画面浮层两处 */}
        <span className="justify-self-end">{frame ? `帧 #${frame.index}` : '无帧'}</span>
      </div>
    </div>
  );
}

/**
 * 演讲者 / 顶部缩略图 / 侧边缩略图布局里的小缩略图：
 * 只负责"看一眼 + 点一下切设备"，触控仍然在大画面里做。
 */
function MiniTile({
  testId,
  deviceId,
  name,
  active,
  onActivate,
  vertical,
}: {
  testId: string;
  deviceId: string;
  name: string;
  active: boolean;
  onActivate: () => void;
  /** 侧边布局：竖着排 */
  vertical: boolean;
}): ReactNode {
  const frame = useSessionStore((state) => state.frames[deviceId]);
  return (
    <button
      type="button"
      data-testid={testId}
      onClick={onActivate}
      title={name}
      className={cn(
        'relative flex shrink-0 flex-col overflow-hidden rounded-sm border bg-[#0b0d12] text-left',
        vertical ? 'h-20 w-full' : 'h-full w-28',
        active ? 'border-brand' : 'border-line hover:border-brand/60',
      )}
    >
      <span className="w-full truncate border-b border-line bg-panel px-1 py-0.5 text-[10px] text-dim">
        {name}
      </span>
      {frame?.imageUrl ? (
        <img
          src={frame.imageUrl}
          alt={`${name} 缩略图`}
          className="pointer-events-none min-h-0 w-full flex-1 object-contain"
          draggable={false}
        />
      ) : (
        <span className="flex flex-1 items-center justify-center text-[10px] text-faint">无帧</span>
      )}
    </button>
  );
}
