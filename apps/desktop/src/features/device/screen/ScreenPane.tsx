/**
 * 画面栏（壳）：空态 / 单画面 / 多开网格 的分支 + 面板头动作 + 底部内容浏览器的可拖布局。
 *
 * 具体渲染拆在 screen/ 子目录：
 *   - screen/single-screen.tsx   单画面（画面 + 覆盖层 + 录制草稿）
 *   - screen/screen-grid.tsx     多开网格（ScreenGrid / GridTile）
 *   - screen/material-area.tsx   素材网格（MaterialArea / ConnectedMaterialArea）
 *   - screen/empty-state.tsx     空态 / "画面在独立窗口"占位
 *   - screen/overlays.tsx        识别框 / OCR / 触控反馈 / 滑动轨迹
 *   - screen/cursor.ts           画面指针样式
 *
 * 底部「内容浏览器」由 `layout/PaneColumns` 注入（`bottomPane`）：只放素材网格，
 * 和 UE 一样挂在投屏下面；独立画面窗口没有这一格。
 */
import { ChevronDown, ChevronUp, Loader2, MousePointerClick, Plus, Power, ScanText } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Group, Panel, Separator, usePanelRef } from 'react-resizable-panels';

import { AndroidMoreMenu } from '@/features/device/controls/AndroidMoreMenu';
import { DeviceControls } from '@/features/device/controls/DeviceControls';
import { useRealtimeKeyboard } from '@/lib/input/use-realtime-keyboard';
import { EmulatorDisplayTabs } from '@/features/device/controls/EmulatorDisplayTabs';
import { GridSplitButton } from '@/features/device/controls/GridSplitButton';
import { MappingSplitButton } from '@/features/device/controls/MappingSplitButton';
import { PcControlSplitButton } from '@/features/device/controls/PcControlSplitButton';
import { isMacWindowUri, isWindowsWindowUri } from '@/features/device/controls/window-post-mode';
import { supportsKeyboardMapping } from '@/lib/device/device-kinds';
import { gridColumnsFor } from '@/features/device/controls/grid-columns';
import { navKeysFor, powerKeyFor } from '@/features/device/controls/nav-keys';
import { RecordingHud } from '@/layout/recording/RecordingHud';
import { RecordTools } from '@/features/device/record/RecordTools';
import { ScreenMarkupTools } from './ScreenMarkupTools';
import { DeviceTabs } from '@/layout/shell/DeviceTabs';
import { SCREEN_LAYOUT } from '@/layout/shell/layout-specs';
import { useLayoutGroup } from '@/layout/shell/useLayoutGroup';
import { GhostButton } from '@/layout/shell/PanelShell';
import { ScreenPaneFrame, ViewportToolGroups, ScreenToolGroup } from './ScreenPaneFrame';
import { ScreenCaptureActions } from './ScreenCaptureActions';
import { ScreenExpandButton } from './ScreenExpandButton';
import { ScreenRunLabel } from './ScreenRunLabel';
import { devLog } from '@/lib/rpc';
import { isPaneWindow, openPaneWindow } from '@/lib/window/windows';
import { activeDevice, connectedDevices, useDeviceStore } from '@/stores/device.store';
import { useNavigationStore } from '@/stores/navigation.store';
import { useSessionStore } from '@/stores/session.store';
import { useKeyboardMapStore } from '@/stores/keyboardMap.store';
import { useUiStore } from '@/stores/ui.store';
import { useOcrStore } from '@/stores/ocr.store';

import { EmptyState, SeparatedWindowNotice } from './empty-state';
import { ScreenGrid } from './screen-grid';
import { SingleScreen } from './single-screen';

/** 上一次记录的画面栏分支（只在变化时打日志） */
let lastBranchKey = '';

/**
 * 素材区收起时的高度：正好放下那一行标题（h-6 = 24px，和工作流下方的「运行日志」标题行同高）。
 * **不能收到 0** —— 0 的话分隔线会贴在面板底边，鼠标抓不住（CONVENTIONS §12.6-6）。
 * 必须和标题行等高：多出来的像素会把列表顶部漏出来。
 */
/** 展开态最小高度：再矮就只剩标题，素材看不见了 */
export function ScreenPane({
  bottomPane,
  viewportTools = false,
}: {
  /** 编辑器画面：工具嵌入画面边缘，不显示外部标题栏；默认布局不变。 */
  readonly viewportTools?: boolean;
  /** 底部内容浏览器（项目树 + 素材网格），由 layout/PaneColumns 注入；独立窗口不传 */
  readonly bottomPane?: ReactNode;
} = {}): ReactNode {
  useRealtimeKeyboard();
  const devices = useDeviceStore((state) => state.devices);
  const activeId = useDeviceStore((state) => state.activeId);
  const gridView = useDeviceStore((state) => state.gridView);
  const toggleGrid = useDeviceStore((state) => state.toggleGrid);
  const toggleDevicePopover = useUiStore((state) => state.toggleDevicePopover);
  const controlMode = useUiStore((state) => state.controlMode);
  const toggleControl = useUiStore((state) => state.toggleControl);
  const setKeyboardMapEditing = useKeyboardMapStore((state) => state.setEditing);
  const ocrStatus = useOcrStore((state) => state.status);
  const ocrDownloading = ocrStatus.state === 'downloading';
  const scanningScreen = useOcrStore((state) => state.scanningScreen);
  const recognizing = useOcrStore((state) => state.recognizing);
  const scanScreenForPick = useOcrStore((state) => state.scanScreenForPick);
  const cancelRecognize = useOcrStore((state) => state.cancelRecognize);
  const ocrScanBusy = scanningScreen || recognizing;
  const pressKey = useSessionStore((state) => state.pressKey);
  const isConnected = useSessionStore((state) => Boolean(state.ready[activeId]));
  // 外壳只需诊断是否有帧；实际帧在 SingleScreen 内订阅，不带动素材区/工具栏。
  const hasFrame = useSessionStore((state) => Boolean(state.frames[activeId]));
  const roiPickActive = useNavigationStore((state) => state.roiPickActive);
  const cancelRoiPick = useNavigationStore((state) => state.cancelRoiPick);

  // 框选小地图时 Esc 取消：和录制框选的取消习惯一致
  useEffect(() => {
    if (!roiPickActive) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') cancelRoiPick();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [roiPickActive, cancelRoiPick]);

  useEffect(() => {
    void useOcrStore.getState().refreshStatus();
  }, []);

  const device = activeDevice(devices, activeId);
  // PC 本机窗口不支持键盘映射：切到 PC 时收掉残留的映射编辑态（否则会挡住普通画面输入）
  const deviceKind = device?.kind;
  useEffect(() => {
    if (deviceKind && !supportsKeyboardMapping(deviceKind)) setKeyboardMapEditing(false);
  }, [deviceKind, setKeyboardMapEditing]);
  // 有没有「已连接 / 连接中」的设备：没有时整排设备工具都不展示（面板头只留「画面」标题 + ＋ 添加设备）
  const hasDeviceTabs = devices.some((item) => item.status === 'connected' || item.status === 'connecting');
  // 本组件在两处渲染：主窗口三栏里的「画面」，以及独立窗口（`?pane=screen`）里那一栏。
  // 只有主窗口需要为"已弹窗"的设备让位；独立窗口里必须照常画。
  const inPane = isPaneWindow();

  const connected = useMemo(() => connectedDevices(devices), [devices]);
  // 自动分列的结果要在面板头显示（「多开 ▾ → 自动（2）」），所以在这里算一次，
  // 而不是只在 ScreenGrid 内部算。宽度由 ScreenGrid 量到后回传（见下方 onMeasure）。
  const [gridBox, setGridBox] = useState<{ width: number; height: number }>({ width: 0, height: 0 });
  // 订阅派生数值而非 frames 整表：新帧尺寸没变就不重绘外壳。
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
  const autoColumns = gridColumnsFor({
    width: gridBox.width,
    height: gridBox.height,
    count: connected.length,
    aspect: widestAspect,
    preference: 'auto',
  });

  // 画面栏到底渲染了哪一支？"连上了却没画面"第一时间要看的就是这个。
  // 只在分支真正变化时打一条，避免 14fps 下刷屏。
  useEffect(() => {
    const key =
      `${activeId}|${device?.name ?? '-'}|${device?.status ?? '-'}|${String(gridView)}|` +
      `${connected.length}|${String(hasFrame)}`;
    if (lastBranchKey !== key) {
      lastBranchKey = key;
      devLog(
        `画面栏分支: activeId=${activeId || '(空)'} 设备=${device?.name ?? '(无)'} 状态=${device?.status ?? '-'} 多开=${String(gridView)} 已连接=${connected.length} 有帧=${String(hasFrame)}`,
      );
    }
  }, [activeId, device?.name, device?.status, gridView, connected.length, hasFrame]);
  // 电源键不是导航键（不在投屏下面那条里）：跟着"设备功能"放面板头。
  // macOS 本机窗口发不了电源键 → 这台设备就不显示
  const powerKey = device ? powerKeyFor(device.kind) : null;

  // 投屏 / 内容浏览器 上下可拖（和 UE 一样：Content Browser 挂在投屏下面）
  const view = useLayoutGroup(bottomPane ? SCREEN_LAYOUT : { id: `${SCREEN_LAYOUT.id}.viewport`, panels: { view: 100 } });
  const materialOpen = useUiStore((state) => state.materialOpen);
  const setMaterialOpen = useUiStore((state) => state.setMaterialOpen);
  const materialRef = usePanelRef();
  useEffect(() => {
    const panel = materialRef.current;
    if (!panel) {
      return;
    }
    if (materialOpen) {
      panel.expand();
    } else {
      panel.collapse();
    }
  }, [materialOpen, materialRef]);

  const navigationActions = !bottomPane && device && navKeysFor(device.kind).length > 0 && (
    <ScreenToolGroup label="设备导航" floating={viewportTools}><DeviceControls deviceId={device.id} deviceName={device.name} kind={device.kind} variant="inline" /></ScreenToolGroup>
  );
  // PC 本机窗口（Windows / macOS）：控制按钮带输入方式选项，按所选投递方式重连；移动端仍是单个开关。
  const hasPcControlModes =
    device?.kind === 'windows' && (isWindowsWindowUri(device.uri) || isMacWindowUri(device.uri));
  const controlActions = (
    <ScreenToolGroup label="画面控制" floating={viewportTools}>
      {hasPcControlModes && device ? (
        <PcControlSplitButton deviceId={device.id} uri={device.uri} connected={isConnected} />
      ) : (
        <GhostButton
          active={controlMode}
          onClick={toggleControl}
          title={controlMode
            ? '控制已开启：点击画面=轻触，拖拽=滑动（录制元素时自动让位）'
            : '控制已关闭：画面上的操作只用于框选/点选录制'}
        >
          <MousePointerClick className="size-3" />控制
        </GhostButton>
      )}
    </ScreenToolGroup>
  );
  const captureActions = (
    <ScreenCaptureActions
      key={`${activeId}:${isConnected ? '1' : '0'}`}
      deviceId={activeId}
      deviceName={device?.name ?? ''}
      connected={isConnected}
      hasFrame={hasFrame}
      viewportTools={viewportTools}
    />
  );
  const ocrActions = (
      <ScreenToolGroup label="文字识别" floating={viewportTools}><GhostButton
        disabled={ocrDownloading}
        onClick={() => {
          if (ocrScanBusy) {
            void cancelRecognize();
            return;
          }
          if (!isConnected) {
            useSessionStore.setState({
              error: `设备未连接：先连上设备才能 OCR 识字（当前 ${device?.name ?? '无设备'}）`,
            });
            return;
          }
          void scanScreenForPick(activeId);
        }}
        title={
          ocrDownloading
            ? `${ocrStatus.stage || '正在加载 PP-OCRv4 模型…'} ${Math.round(ocrStatus.progress)}%`
            : ocrScanBusy
              ? '停止 OCR 扫描（推理在后台结束，不再阻塞界面）'
              : isConnected
                ? '扫描当前画面文字'
                : `设备未连接：先连上设备才能 OCR 识字（当前 ${device?.name ?? '无设备'}）`
        }
      >
        {ocrDownloading || ocrScanBusy ? (
          <Loader2 className="size-3 animate-spin" />
        ) : (
          <ScanText className="size-3" />
        )}
        {ocrDownloading ? `${Math.round(ocrStatus.progress)}%` : ocrScanBusy ? '停止' : 'OCR'}
      </GhostButton>
      </ScreenToolGroup>
  );
  // 多开 + 分列 = 一颗连体按钮：标准布局挂在设备标签条右端、全屏按钮左边；嵌入视口时留在浮动工具组。
  const gridAction = (
    <GridSplitButton
      active={gridView}
      connectedCount={connected.length}
      deviceCount={devices.length}
      autoColumns={autoColumns}
      onToggle={() => {
        // 不用禁用：点了没反应才是最难排查的。这里直接把原因写在顶部错误条
        if (connected.length === 0) {
          useSessionStore.setState({
            error: `多开需要至少 1 台已连接设备（当前 ${devices.length} 台设备，0 台已连接）`,
          });
          return;
        }
        setKeyboardMapEditing(false);
        toggleGrid();
      }}
    />
  );
  // 键位映射只服务移动端（把电脑键盘映射成触屏操作）；PC 本机窗口不需要，整组不展示。
  const showMapping = device ? supportsKeyboardMapping(device.kind) : true;
  const layoutActions = (
    <>
      {showMapping ? <ScreenToolGroup label="键位映射" floating={viewportTools}><MappingSplitButton /></ScreenToolGroup> : null}
      {viewportTools ? <ScreenToolGroup label="多开布局" floating>{gridAction}</ScreenToolGroup> : null}
    </>
  );
  const powerAction = powerKey ? (
    <ScreenToolGroup label="电源" floating={viewportTools}><GhostButton
      disabled={!isConnected}
      onClick={() => void pressKey(activeId, powerKey.id)}
      title={
        isConnected
          ? powerKey.hint
          : `设备未连接：先连上设备才能按键（当前 ${device?.name ?? '无设备'}）`
      }
    >
      <Power className="size-3" />
      {powerKey.label}
    </GhostButton></ScreenToolGroup>
  ) : null;
  const recordActions = inPane ? (
    <ScreenToolGroup label="录制工具" floating={viewportTools}>
      <RecordTools deviceId={activeId} />
    </ScreenToolGroup>
  ) : null;
  const markupActions = device && !gridView ? (
    <ScreenToolGroup label="画面标注" floating={viewportTools}>
      <ScreenMarkupTools deviceId={device.id} />
    </ScreenToolGroup>
  ) : null;
  // 导航键从面板头挪到画面下方（手机底部那排键）；只有嵌入视口浮动工具时才留在顶部工具组里。
  const primaryActions = <>{viewportTools ? navigationActions : null}{controlActions}{layoutActions}{recordActions}{markupActions}</>;
  const hasDeviceControls = !viewportTools && !bottomPane && Boolean(device) && navKeysFor(device!.kind).length > 0;
  // 单画面：导航键并入画面下方的帧信息栏（小号按钮）；多开：每块瓦片自己的脚栏里各带一份。
  const footerControls = hasDeviceControls ? (
    <DeviceControls deviceId={device!.id} deviceName={device!.name} kind={device!.kind} variant="strip" />
  ) : null;

  // 面板宽度决定哪些工具放不进一条。放不下的进同一个 ⋮「更多」菜单 ——
  // 不再另造一个横向溢出菜单（用户反馈窄屏会出现两条菜单栏）。
  const headerRef = useRef<HTMLDivElement>(null);
  const [headerWidth, setHeaderWidth] = useState(0);
  useEffect(() => {
    const node = headerRef.current;
    if (!node) return;
    const measure = (width: number): void => {
      if (width > 0) setHeaderWidth(width);
    };
    measure(node.getBoundingClientRect().width);
    const observer = new ResizeObserver(([entry]) => {
      if (entry) measure(entry.contentRect.width);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const compact = headerWidth > 0 && headerWidth < 560;
  // 再窄才把主工具也收进菜单；只收 OCR/电源时给工具让出标题的位置就够一行了。
  const narrow = headerWidth > 0 && headerWidth < 320;
  const hideTitle = headerWidth > 0 && headerWidth < 420;
  const displaysNode = <EmulatorDisplayTabs />;
  const overflowActions = narrow || compact ? (
    <>
      {narrow && primaryActions}
      {compact && viewportTools && displaysNode}
      {compact && captureActions}
      {compact && ocrActions}
      {compact && powerAction}
    </>
  ) : null;
  const deviceMenu = device?.kind === 'android' || device?.kind === 'emulator';
  const moreMenu = deviceMenu || compact || narrow ? (
    <ScreenToolGroup label="更多" floating={viewportTools}><AndroidMoreMenu
      key={device?.id ?? 'none'}
      deviceId={device?.id}
      deviceName={device?.name}
      kind={device?.kind}
      extra={overflowActions}
      addDisplay={viewportTools ? undefined : (close) => <EmulatorDisplayTabs addOnly onOpen={close} />}
    /></ScreenToolGroup>
  ) : null;
  const addDeviceAction = (
    <button
      type="button"
      data-testid="screen-add-device"
      aria-label="添加设备"
      title="添加设备（Android / iPhone / 本机窗口）"
      onClick={() => toggleDevicePopover(true)}
      className="flex size-5 shrink-0 items-center justify-center rounded-sm text-dim hover:bg-raised hover:text-fg focus-visible:outline focus-visible:outline-1 focus-visible:outline-brand"
    >
      <Plus className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
    </button>
  );
  // 面板头分两排（编辑器标签样式）：上排是「画面」标题 + 设备标签 + 添加设备（＋），下排只放功能按钮。
  // 没有已连接设备时不占标签那一行，标题和 ＋ 还是原来的一行。
  const tabStrip = hasDeviceTabs ? (
    <div
      data-testid="screen-device-strip"
      className="flex h-7 items-center border-b border-line bg-panel pr-1.5 pl-1"
    >
      {hideTitle ? null : (
        <>
          <span data-testid="screen-strip-title" className="shrink-0 px-2 text-panelhead font-medium text-fg">画面</span>
          <span className="mx-1 h-3 w-px shrink-0 bg-line" aria-hidden="true" />
        </>
      )}
      <div
        data-testid="screen-device-strip-scroll"
        className="flex min-w-0 flex-1 items-center overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        <DeviceTabs inline />
      </div>
      {/* 添加设备固定在标签滚动区外，标签再多也不会被滚走 */}
      <span data-testid="screen-strip-add" className="ml-0.5 flex shrink-0 items-center">{addDeviceAction}</span>
      <ScreenToolGroup label="多开布局" floating={false}>{gridAction}</ScreenToolGroup>
      <ScreenExpandButton />
    </div>
  ) : null;
  // 下排左侧：当前设备正在跑的工作流名字（没在跑时为空，空白由弹性槽撑住，按钮仍靠右）
  const titleExtra = hasDeviceTabs ? (
    <ScreenRunLabel />
  ) : (
    <span className="ml-1 flex shrink-0 items-center">{addDeviceAction}</span>
  );
  const headerActions = (
    <>
      {compact ? null : captureActions}
      {compact ? null : ocrActions}
      {moreMenu}
      {compact ? null : <>{!viewportTools && powerKey ? <span className="mx-0.5 h-3 w-px bg-line" /> : null}{powerAction}</>}
    </>
  );

  return (
    <div ref={headerRef} className="h-full min-h-0">
      <ScreenPaneFrame viewportTools={viewportTools} hideTitle={hideTitle} tabStrip={viewportTools ? null : tabStrip} titleExtra={viewportTools ? null : titleExtra} primary={narrow || !hasDeviceTabs ? null : primaryActions} actions={hasDeviceTabs ? headerActions : null}>
        {/* 画面 + 紧跟其下的设备控制条（返回/桌面/最近任务/电源/控制/录操作）。
            素材区在「内容浏览器」底部；项目树在工作区（右栏）。 */}
        <Group
          id={SCREEN_LAYOUT.id}
          orientation="vertical"
          defaultLayout={view.defaultLayout}
          onLayoutChanged={view.onLayoutChanged}
          groupRef={view.groupRef}
          className="h-full"
        >
          <Panel
            id="view"
            defaultSize={bottomPane ? '62%' : '100%'}
            minSize="30%"
            style={{ overflow: 'hidden' }}
          >
            <div className="flex h-full min-h-0 flex-col bg-canvas">
              <div
                className={
                  viewportTools ? 'flex min-h-0 flex-1 flex-col' : 'flex min-h-0 flex-1 flex-col gap-1 p-2'
                }
              >
                <div
                  data-testid="recording-hud-host"
                  className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
                >
                  {gridView ? (
                    <ScreenGrid onMeasure={setGridBox} />
                  ) : device?.status === 'connected' && device.windowed && !inPane ? (
                    // 画面已经被弹到独立窗口：这里让位，不再重复渲染同一路投屏。
                    // 以前两个 WebView 各拉一遍帧、各解一遍 JPEG，主窗口这块留着旧画面 ——
                    // 看起来像"独立窗口没生效"，其实是同一台设备画了两份。
                    <SeparatedWindowNotice
                      deviceId={device.id}
                      deviceName={device.name}
                      onOpen={() => void openPaneWindow('screen', device.id)}
                    />
                  ) : device?.status === 'connected' ? (
                    <SingleScreen
                      deviceId={device.id}
                      deviceName={device.name}
                      resolution={device.resolution}
                      controls={footerControls}
                    />
                  ) : (
                    <EmptyState onOpenPanel={() => toggleDevicePopover(true)} />
                  )}
                  <RecordingHud />
                  {viewportTools && hasDeviceTabs && <ViewportToolGroups primary={narrow ? null : primaryActions} actions={headerActions} displays={compact ? null : displaysNode} />}
                </div>
              </div>
            </div>
          </Panel>
          {bottomPane ? (
            <>
              <Separator
                className="h-px bg-line transition-colors hover:bg-brand"
                title="拖动改内容浏览器高度"
              />
              <Panel
                id="materials"
                defaultSize="38%"
                minSize="140px"
                collapsible
                collapsedSize="24px"
                panelRef={materialRef}
                onResize={() => {
                  const collapsed = materialRef.current?.isCollapsed() ?? false;
                  if (materialOpen !== !collapsed) {
                    setMaterialOpen(!collapsed);
                  }
                }}
                style={{ overflow: 'hidden' }}
              >
                <div className="flex h-full min-h-0 flex-col bg-panel">
                  <div
                    data-testid="content-browser-header"
                    className="grid h-6 shrink-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 border-b border-line px-2 text-badge text-dim"
                  >
                    <div className="flex min-w-0 items-center gap-1">
                      <span className="truncate">内容浏览器</span>
                      <span className="shrink-0 text-[10px] text-faint">素材</span>
                    </div>
                    <div className="flex items-center justify-center">
                      {device && (
                        <DeviceControls
                          deviceId={device.id}
                          deviceName={device.name}
                          kind={device.kind}
                          variant="inline"
                        />
                      )}
                    </div>
                    <button
                      type="button"
                      data-testid="content-browser-collapse"
                      aria-label={materialOpen ? '收起内容浏览器' : '展开内容浏览器'}
                      aria-expanded={materialOpen}
                      onClick={() => setMaterialOpen(!materialOpen)}
                      className="flex size-5 items-center justify-center justify-self-end rounded-sm text-dim hover:bg-raised hover:text-fg"
                    >
                      {materialOpen ? <ChevronDown className="size-3" /> : <ChevronUp className="size-3" />}
                    </button>
                  </div>
                  {materialOpen ? <div className="min-h-0 flex-1 overflow-hidden">{bottomPane}</div> : null}
                </div>
              </Panel>
            </>
          ) : null}
        </Group>
      </ScreenPaneFrame>
    </div>
  );
}

// 公开导出保持原路径（@/features/device/ScreenPane）零改动：单测直接渲染素材区 / 校验指针样式。
export { MaterialArea } from './material-area';
export { screenCursorClass } from './cursor';
