/**
 * 地图工作区：一份文档就是一张地图（或一张还没创建的新地图），两块停靠面板——地图画布、路点与路线。
 *
 * 画布上叠加工具条、录制地图、朝向感知、取色器、图片处理与通行区域编辑；
 * 采集、截图/导入、图片副本与通行区域各自在子目录里实现，这里只做状态编排。
 */
import { ScanLine } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { confirmAction } from '@/components/ConfirmAction';
import { VIEWPORT_TOOL_BUTTON, VIEWPORT_TOOL_GROUP } from '@/layout/shell/viewport-tool-style';
import { NavigationDockLayout } from '@/layout/nav-common/docking/NavigationDockLayout';
import { NAV_BUTTON } from '@/layout/nav-common/navigation-theme';
import { usePerception } from '@/layout/perception/use-perception';
import { messageOf } from '@/lib/errors';
import { pickFileResult } from '@/lib/window/native-dialog';
import { type NavPixel, captureNavFrame, createNavMap, importNavMap, readNavPixel } from '@/lib/rpc';
import { useDeviceStore } from '@/stores/device.store';
import { useMapDocumentsStore } from '@/stores/map-documents.store';
import { useNavigationStore } from '@/stores/navigation.store';
import { useSessionStore } from '@/stores/session.store';
import { CapturePreview } from './capture/CapturePreview';
import { RecordingPanel } from './capture/RecordingPanel';
import { useMinimapScan } from './capture/use-minimap-scan';
import { ColorSampler } from './canvas/ColorSampler';
import { ImageViewToolbar, type ImageViewCommand } from './canvas/ImageViewToolbar';
import { MapCanvas } from './canvas/MapCanvas';
import { MapStatusBar } from './canvas/MapStatusBar';
import { MapToolRail } from './canvas/MapToolRail';
import { type Point } from './canvas/map-view-geometry';
import { isCanvasTool, type MapRailTool } from './canvas/map-tool';
import { NewMapDialog } from './create/NewMapDialog';
import { NewMapPanel } from './create/NewMapPanel';
import { FacingConfigPanel } from './facing/FacingConfigPanel';
import { ImageActionToolbar } from './image/ImageActionToolbar';
import { MapImageToolDetails } from './image/MapImageToolDetails';
import { useMapImageEditing } from './image/use-map-image-editing';
import { useMapLibrary } from './use-map-library';
import { UnsavedWalkabilityDialog } from './walkability/UnsavedWalkabilityDialog';
import { WalkabilityWorkspace } from './walkability/WalkabilityWorkspace';
import { useWalkabilityEditSession } from './walkability/use-walkability-edit-session';
import { WaypointInspector } from './waypoints/WaypointInspector';
import { useRoutePose } from './waypoints/use-route-pose';

const DOCK_STORAGE_KEY = 'gamepilot.map.dock.v1';

function toggleSet(current: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const next = new Set(current);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

export interface MapWorkspaceProps {
  /** Key of the document in the map document store. */
  readonly documentId: string;
  /** The map this document shows; null for a new map that is still being created. */
  readonly mapId: string | null;
  readonly projectId?: string;
  readonly active?: boolean;
}

export function MapWorkspace({ documentId, mapId, projectId = 'default', active = true }: MapWorkspaceProps): ReactNode {
  const state = useMapLibrary(projectId, mapId ?? undefined, { single: true });
  const [namingMap, setNamingMap] = useState(mapId === null);
  const [draftName, setDraftName] = useState<string | null>(null);
  const walkability = useWalkabilityEditSession();
  const deviceId = useDeviceStore((store) => store.activeId);
  const connected = useSessionStore((store) => (deviceId ? Boolean(store.ready[deviceId]) : false));
  const [routeMargin, setRouteMargin] = useState(0);
  const [routeGrid, setRouteGrid] = useState(1);
  const routePose = useRoutePose({
    margin: routeMargin, gridSize: routeGrid,
    mapId: state.map?.id ?? null,
    waypoints: state.waypoints,
    deviceId: connected ? deviceId || null : null,
    roi: state.map?.minimapRoi ?? null,
    processingKey: JSON.stringify(state.processing),
  });
  const [captureExpanded, setCaptureExpanded] = useState(false);
  const [recordingOpen, setRecordingOpen] = useState(false);
  const [editingMap, setEditingMap] = useState<string | null>(null);
  const [imageToolsOpen, setImageToolsOpen] = useState(false);
  const showingImage = Boolean(state.map && editingMap === state.map.id && imageToolsOpen);
  const imageState = useRef({ dirty: false, busy: false });
  const leaveImage = (): boolean => {
    if (imageState.current.busy) return false;
    imageState.current = { dirty: false, busy: false }; setEditingMap(null); setImageToolsOpen(false); return true;
  };
  const imageEditor = useMapImageEditing({
    mapId: state.map && editingMap === state.map.id ? state.map.id : null,
    name: state.map?.name ?? '', width: state.map?.width ?? 0, height: state.map?.height ?? 0,
  });
  const imageBusy = imageEditor.busy;
  useEffect(() => { imageState.current = { dirty: imageEditor.dirty, busy: imageEditor.busy }; }, [imageEditor.dirty, imageEditor.busy]);
  const imagePreviewActive = Boolean(state.map && editingMap === state.map.id && (showingImage || imageEditor.dirty));
  const [viewCommand, setViewCommand] = useState<ImageViewCommand>({ id: 0, type: 'fit' });

  const [tool, setTool] = useState<MapRailTool>('select');
  const [routeDetailsOpen, setRouteDetailsOpen] = useState(false);
  const [shotName, setShotName] = useState('');
  const [shotBusy, setShotBusy] = useState(false);
  const [importBusy, setImportBusy] = useState(false);
  const [cursor, setCursor] = useState<Point | null>(null);
  const [zoomPercent, setZoomPercent] = useState(100);
  const [showWaypoints, setShowWaypoints] = useState(true);
  const [hiddenIds, setHiddenIds] = useState<ReadonlySet<string>>(() => new Set());
  const [lockedIds, setLockedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pixel, setPixel] = useState<NavPixel | null>(null);
  const [localError, setLocalError] = useState('');
  const onZoomChange = useCallback((percent: number) => setZoomPercent(percent), []);

  const completeNewMap = async (createdId: string): Promise<void> => {
    // Continuing a scan reloads this map; a draft tab becomes the new map; a map tab opens the new one beside it.
    const created = { id: createdId, name: newMapName(), projectId };
    if (createdId === mapId) await state.refresh(createdId);
    else if (mapId === null) useMapDocumentsStore.getState().promoteDraft(documentId, created);
    else useMapDocumentsStore.getState().openMap(created);
    setDraftName(null);
    setRecordingOpen(false);
    setShotName('');
    setTool('select');
    setCaptureExpanded(false);
  };
  const scan = useMinimapScan({
    deviceId: connected && !walkability.mapId ? deviceId || null : null,
    defaultName: draftName ?? `地图 ${state.maps.length + 1}`,
    projectId,
    active,
    onSaved: completeNewMap,
    onExit: () => { setCaptureExpanded(false); },
    onStarted: () => { setCaptureExpanded(false); },
  });
  // 朝向感知按地图保存；没有地图时没有可编辑的配置。
  const perception = usePerception({ mapId: state.map?.id ?? null, deviceId: deviceId || null, connected, scope: 'map' });
  const pickPerceptionRoi = async (): Promise<void> => {
    perception.cancelLive();
    const sourceMap = state.map?.id;
    const sourceDevice = deviceId;
    const roi = await useNavigationStore.getState().requestRoiPick();
    if (roi && sourceMap === state.map?.id && sourceDevice === useDeviceStore.getState().activeId) await perception.setRoiAndCapture(roi);
  };
  const busy = scan.scanning || scan.busy || shotBusy || importBusy;
  
  const openImageAction = async () => {
    if (!state.map || scan.scanning || imageState.current.busy) return;
    if (walkability.mapId && !(await walkability.leave())) return;
    setCaptureExpanded(false); setEditingMap(state.map.id); setImageToolsOpen(value => editingMap === state.map!.id ? !value : true);
  };
  /** Canvas tools never select a business workspace; source actions are explicit exceptions. */
  const chooseTool = async (next: MapRailTool): Promise<void> => {
    if (draftName !== null && !['select', 'capture', 'screenshot'].includes(next)) return;
    if (walkability.mapId && !(await walkability.leave())) return;
    if (scan.scanning && (next === 'waypoint' || next === 'screenshot')) return;
    if (next === 'processing') { await openImageAction(); return; }
    if (imageState.current.busy) return;
    if (next !== 'select' && editingMap && !leaveImage()) return;
    setImageToolsOpen(false);
    setTool(next);
    setRecordingOpen(next === 'capture' || next === 'screenshot');
    if (next === 'waypoint') setRouteDetailsOpen(true);
  };
  const closePerception = async (): Promise<void> => {
    if (perception.editingFrame && !(await confirmAction({ message: '放弃当前箭头标注？', confirmLabel: '放弃标注' }))) return;
    perception.cancelLive(); perception.cancelAnnotation(); await chooseTool('select');
  };
  const selectWaypoint = (id: string | null): void => { setSelectedId(id); if (id) setRouteDetailsOpen(true); };
  const editWalkability = (): void => {
    if (state.map && !scan.scanning && leaveImage()) { setCaptureExpanded(false); walkability.open(state.map.id); }
  };

  const newMapName = (): string => draftName ?? (shotName.trim() || `地图 ${state.maps.length + 1}`);
  const importMap = async (): Promise<void> => {
    if (busy) return;
    setLocalError('');
    setImportBusy(true);
    try {
      const picked = await pickFileResult('选择地图图片', ['png', 'jpg', 'jpeg', 'bmp', 'webp']);
      if (picked.kind === 'cancelled') return;
      if (picked.kind === 'unavailable') { setLocalError(picked.reason); return; }
      const created = await importNavMap(newMapName(), picked.path, projectId);
      await completeNewMap(created.map.id);
    } catch (cause) {
      setLocalError(messageOf(cause));
    } finally {
      setImportBusy(false);
    }
  };
  const shootMap = async (): Promise<void> => {
    if (!connected || !deviceId || busy) return;
    setLocalError('');
    setShotBusy(true);
    try {
      const shot = await captureNavFrame(deviceId);
      const created = await createNavMap(newMapName(), shot.image, projectId);
      await completeNewMap(created.map.id);
    } catch (cause) {
      setLocalError(messageOf(cause));
    } finally {
      setShotBusy(false);
    }
  };
  const sample = async (x: number, y: number): Promise<void> => {
    if (!state.map) return;
    setLocalError('');
    try {
      setPixel(await readNavPixel(state.map.id, x, y));
    } catch (cause) {
      setPixel(null);
      setLocalError(messageOf(cause));
    }
  };

  const startDraft = async (name: string): Promise<void> => {
    if (scan.scanning || scan.busy || imageBusy || state.busy) return;
    if (walkability.mapId && !(await walkability.leave())) return;
    if (perception.dirty && !(await confirmAction({ message: '当前朝向感知配置尚未保存，新建地图将丢弃修改。' }))) return;
    try { await state.flush(); } catch (cause) { setLocalError(messageOf(cause)); return; }
    if (editingMap && !leaveImage()) return;
    perception.cancelLive(); perception.cancelAnnotation(); routePose.clear();
    setSelectedId(null); setPixel(null); setCursor(null);
    setCaptureExpanded(false); setRecordingOpen(false); setShotName(name); scan.setName(name);
    setDraftName(name); setTool('select'); setNamingMap(false);
  };
  const cancelDraft = (): void => {
    if (busy) return;
    void useMapDocumentsStore.getState().closeDocument(documentId);
  };
  const deleteWaypoint = (id: string): void => {
    if (scan.scanning) return;
    if (selectedId === id) setSelectedId(null);
    state.deleteWaypoint(id);
  };

  // Closing the document saves what it can and refuses while an operation is in flight.
  useLayoutEffect(() => useMapDocumentsStore.getState().registerDocument(documentId, {
    close: async () => {
      if (scan.scanning || state.busy || imageBusy || scan.busy || shotBusy || importBusy || perception.editingFrame || perception.saving || perception.capturing || perception.observing || imageEditor.dirty) return false;
      if (walkability.mapId && !(await walkability.leave())) return false;
      if (perception.dirty && !(await perception.save())) return false;
      await state.flush();
      perception.cancelLive(); perception.cancelAnnotation();
      return true;
    },
  }));

  // The tab carries the map's name, including after a rename.
  const mapName = state.map?.name;
  useEffect(() => { if (mapName) useMapDocumentsStore.getState().renameDocument(documentId, mapName); }, [documentId, mapName]);
  const error = state.error || localError;
  const captureImage = scan.scanning ? scan.status?.preview ?? null : scan.roiPreview;
  const viewingCapture = captureExpanded && !perception.editingFrame;
  const canvasBusy = !!perception.editingFrame || !!walkability.mapId;
  const toolPanelsVisible = !canvasBusy && !showingImage;
  const stopPointer = (event: { stopPropagation: () => void }) => event.stopPropagation();

  const mapPanel = (
    <div className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {!canvasBusy ? <div className="pointer-events-none absolute left-2 top-2 z-10 max-w-[calc(100%-16px)]"><MapToolRail viewport tool={showingImage ? 'processing' : tool} hasMap={Boolean(state.map)} showWaypoints={showWaypoints} onTool={next => { void chooseTool(next); }} onToggleWaypoints={() => setShowWaypoints(value => !value)} processingTools={showingImage ? <ImageActionToolbar floating onAction={imageEditor.action} disabled={imageEditor.busy || imageEditor.rendering} canUndo={imageEditor.canUndo} canRedo={imageEditor.canRedo} /> : undefined} /></div> : null}
      {!canvasBusy ? <div className={`absolute right-2 top-2 z-10 flex flex-row flex-nowrap items-center ${VIEWPORT_TOOL_GROUP}`}>
        {state.map ? <button type="button" className={`${VIEWPORT_TOOL_BUTTON} w-auto gap-1 whitespace-nowrap px-2`} disabled={scan.scanning || imageBusy} onClick={editWalkability}><ScanLine aria-hidden="true" />编辑通行区域</button> : null}
        {state.map ? <button type="button" className={`${VIEWPORT_TOOL_BUTTON} w-auto gap-1 whitespace-nowrap px-2`} aria-pressed={tool === 'facing'} disabled={scan.scanning || imageBusy} onClick={() => { void chooseTool('facing'); }}>配置朝向感知</button> : null}
        <button type="button" className={`${VIEWPORT_TOOL_BUTTON} w-auto gap-1 whitespace-nowrap px-2`} aria-expanded={recordingOpen} disabled={imageBusy || (!scan.scanning && scan.busy) || shotBusy || importBusy} onClick={() => { if (recordingOpen) setRecordingOpen(false); else void chooseTool('capture'); }}>录制地图</button>
      </div> : null}
      <RecordingPanel
        hidden={!recordingOpen || canvasBusy || showingImage}
        scan={scan} tool={tool} deviceId={deviceId} connected={connected} expanded={viewingCapture} imageBusy={imageBusy}
        disabledReason={walkability.mapId ? '编辑通行图中' : undefined}
        onChooseTool={next => { void chooseTool(next); }}
        onToggleExpand={() => setCaptureExpanded(current => !current)}
        onClose={() => setRecordingOpen(false)}
        onContinue={state.map ? () => { scan.setName(`${state.map!.name} 续采`); void scan.start(state.map!.id); } : undefined}
      />
      {tool === 'facing' && !walkability.mapId && !showingImage ? <FacingConfigPanel perception={perception} connected={connected} onPickRoi={() => void pickPerceptionRoi()} onClose={() => { void closePerception(); }} /> : null}
      {showingImage && state.map && (imageEditor.cropOpen || imageEditor.ocrPending || imageEditor.text || imageEditor.error) ? <div role="region" aria-label="图片工具详情" className="absolute right-2 top-12 z-20 max-h-[calc(100%-96px)] w-72 max-w-[calc(100%-16px)] overflow-auto rounded-sm border border-line bg-panel" onPointerDown={stopPointer} onMouseDown={stopPointer} onWheel={stopPointer}><MapImageToolDetails controller={imageEditor} width={state.map.width} height={state.map.height} /></div> : null}
      {tool === 'color' && toolPanelsVisible ? <section aria-label="取色器属性" className="absolute left-2 top-12 z-20 w-64 max-w-[calc(100%-16px)] rounded-sm border border-line bg-panel" onPointerDown={stopPointer} onMouseDown={stopPointer} onWheel={stopPointer}><ColorSampler pixel={pixel} onApplyThreshold={gray => state.changeProcessing({ threshold: gray })} /></section> : null}
      {draftName === null && tool === 'screenshot' && toolPanelsVisible ? <div role="region" aria-label="地图创建工具" className="absolute left-2 top-12 z-20 w-[min(320px,calc(100%-16px))] rounded border border-line bg-panel/90 backdrop-blur-sm" onPointerDown={stopPointer} onMouseDown={stopPointer} onWheel={stopPointer}><NewMapPanel connected={connected} busy={shotBusy || importBusy} name={shotName} onNameChange={setShotName} onShoot={() => void shootMap()} onImport={() => void importMap()} /></div> : null}
      {!state.map && toolPanelsVisible && !viewingCapture ? <div role={draftName !== null ? 'region' : 'img'} aria-label="准备地图空画布" className="flex min-h-0 flex-1 items-center justify-center bg-canvas">{draftName !== null ? <section aria-label="新地图草稿" className="flex w-80 max-w-full flex-col gap-3 p-4">
        <h2 className="text-body font-medium text-fg">{draftName}</h2>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={NAV_BUTTON} disabled={!connected || busy} onClick={() => void shootMap()}>拍摄当前画面</button>
          <button type="button" className={NAV_BUTTON} disabled={busy} onClick={() => void importMap()}>导入图片</button>
          <button type="button" className={NAV_BUTTON} disabled={busy} onClick={() => { void chooseTool('capture'); }}>采集地图</button>
        </div>
        <button type="button" className={`${NAV_BUTTON} self-start text-dim`} disabled={busy} onClick={cancelDraft}>取消新建</button>
      </section> : <span className="text-badge text-dim">选择一种方式创建地图</span>}</div> : viewingCapture ? (
        <CapturePreview onDisplayed={scan.previewDisplayed} image={captureImage} status={scan.scanning ? scan.status : undefined} scanning={scan.scanning} error={scan.error} width={scan.status?.width ?? 0} height={scan.status?.height ?? 0} onClose={() => setCaptureExpanded(false)} />
      ) : state.map ? (
        <MapCanvas
          key={state.map.id}
          overlay={walkability.mapId === state.map.id ? (camera, onCameraChange) => <WalkabilityWorkspace embedded originalImage={state.preview} camera={camera} onCameraChange={onCameraChange} mapId={state.map!.id} width={state.map!.width} height={state.map!.height} onState={walkability.onState} onSaveReady={walkability.onSaveReady} onClose={walkability.close} onSaved={() => { routePose.clear(); }} /> : undefined}
          viewCommand={viewCommand}
          image={imagePreviewActive ? imageEditor.preview?.image ?? state.preview : state.preview}
          width={imagePreviewActive ? imageEditor.preview?.width ?? state.map.width : state.map.width}
          height={imagePreviewActive ? imageEditor.preview?.height ?? state.map.height : state.map.height}
          waypoints={!imagePreviewActive && showWaypoints ? state.waypoints : []}
          hiddenIds={hiddenIds}
          lockedIds={lockedIds}
          selectedId={selectedId}
          tool={imagePreviewActive || perception.editingFrame ? 'select' : isCanvasTool(tool) ? tool : 'select'}
          route={imagePreviewActive ? [] : routePose.route}
          pose={imagePreviewActive ? null : routePose.pose}
          sample={pixel ? { x: pixel.x, y: pixel.y } : null}
          onSample={(x, y) => { if (!perception.editingFrame) void sample(x, y); }}
          onAdd={(x, y) => { if (!scan.scanning && !perception.editingFrame) state.addWaypoint(x, y); }}
          onSelect={selectWaypoint}
          onMove={(id, x, y) => { if (!scan.scanning && !perception.editingFrame) state.moveWaypoint(id, x, y); }}
          onCursorChange={setCursor}
          onZoomChange={onZoomChange}
        />
      ) : null}
      {state.map && !viewingCapture && !canvasBusy ? (
        <div aria-label="地图底栏" className="pointer-events-none absolute inset-x-2 bottom-2 z-10 flex items-end justify-between gap-2">
          <div className="pointer-events-auto" onPointerDown={stopPointer} onMouseDown={stopPointer} onMouseUp={stopPointer}><ImageViewToolbar compact floating percent={zoomPercent} onAction={type => setViewCommand(current => ({ id: current.id + 1, type }))} /></div>
          <span className="flex-1" />
          <MapStatusBar cursor={cursor} waypointCount={state.waypoints.length} />
        </div>
      ) : null}
    </div>
  );

  const waypointPanel = (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-canvas" hidden={showingImage} inert={showingImage}>
      <WaypointInspector
        map={state.map} waypoints={state.waypoints} hiddenIds={hiddenIds} lockedIds={lockedIds} selectedId={selectedId} routePose={routePose}
        margin={routeMargin} grid={routeGrid} onMargin={setRouteMargin} onGrid={setRouteGrid}
        locked={Boolean(walkability.mapId)} scanning={scan.scanning}
        detailsOpen={routeDetailsOpen} onDetailsOpen={setRouteDetailsOpen}
        onAddTool={() => setTool('waypoint')} onSelectTool={() => setTool('select')}
        onSelect={selectWaypoint} onRename={state.renameWaypoint} onDelete={deleteWaypoint}
        onToggleHidden={id => setHiddenIds(current => toggleSet(current, id))}
        onToggleLocked={id => setLockedIds(current => toggleSet(current, id))}
      />
    </div>
  );

  return (
    <section id="map-workspace" aria-label="地图工作区" data-testid="map-workspace" aria-busy={state.busy}
      className="relative flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-panel text-body text-fg">
      {namingMap ? <NewMapDialog defaultName={`地图 ${state.maps.length + 1}`} onConfirm={name => { void startDraft(name); }} onCancel={cancelDraft} /> : null}
      {walkability.dialog.open ? <UnsavedWalkabilityDialog busy={walkability.dialog.saving} error={walkability.dialog.error} onCancel={walkability.dialog.cancel} onDiscard={walkability.dialog.discard} onSave={walkability.dialog.save} /> : null}
      {error ? (
        <div role="alert" className="flex shrink-0 items-center gap-2 border-b border-line bg-panel px-3 py-1 text-badge text-failed">
          <span className="min-w-0 flex-1 break-words">{error}</span>
          <button type="button" aria-label="关闭错误" title="关闭错误" className="shrink-0 rounded-sm px-1 text-dim hover:bg-raised hover:text-fg"
            onClick={() => { state.dismissError(); setLocalError(''); }}>×</button>
        </div>
      ) : null}
      <div inert={namingMap} className="flex min-h-0 min-w-0 flex-1">
        <div data-testid="map-main-surface" className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden" onKeyDown={event => { if ((event.target as HTMLElement).closest('[role="tab"], [role="separator"], [role="menu"]')) event.stopPropagation(); }} onKeyUp={event => { if ((event.target as HTMLElement).closest('[role="tab"], [role="separator"], [role="menu"]')) event.stopPropagation(); }}>
          <NavigationDockLayout storageKey={DOCK_STORAGE_KEY} panels={[{ id: 'map', title: '地图', content: mapPanel }, { id: 'properties', title: '路点与路线', content: waypointPanel }]} />
        </div>
      </div>
    </section>
  );
}
