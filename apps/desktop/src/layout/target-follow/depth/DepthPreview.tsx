/** Latest-frame depth visualization; never controls device motion. */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { GroundSource, TargetRouteView } from '@/lib/rpc/nav-target';
import { controlSummary, engineFrame } from '../route/engine-route-view';
import { decodeDepth, depthEstimate, depthRelease, type DepthEstimate, type DepthBackend } from '@/lib/rpc/depth';
import { depthPreviewFrame } from './depth-preview-frame';
import { messageOf } from '@/lib/errors';
import { useSessionStore } from '@/stores/session.store';
import { DepthDistanceOverlay } from './DepthDistanceOverlay';
import { DepthRegionEditor } from './DepthRegionEditor';
import { defaultAvoidance, type AvoidanceConfig } from '@/lib/rpc/avoidance-types';
import { AvoidanceOverlay } from './AvoidanceOverlay';
import { createDepthPreviewLoop, isBusyError } from './depth-preview-loop';
import { DepthViewportTools } from './DepthViewportTools';
import { useDepthModel } from './use-depth-model';
import { navRoutePreview } from '@/lib/rpc/nav-route';
import { buildRouteFollow } from '../route/route-follow-request';
import { DEFAULT_GROUND_SOURCE } from '../route/ground-source-storage';
import { DepthRouteOverlay } from './DepthRouteOverlay';
import { regionPointer } from './depth-region-geometry';

// Serialize across stop/restart and device changes, not just within one loop.
let pendingEstimate: Promise<unknown> = Promise.resolve();

const ARROWS: Record<string, string> = { '0,-1': '↑', '1,-1': '↗', '1,0': '→', '1,1': '↘', '0,1': '↓', '-1,1': '↙', '-1,0': '←', '-1,-1': '↖' };
/** The direction keys the engine is holding right now; '停' when none. */
const commandArrow = (command: readonly [number, number]) => ARROWS[`${command[0]},${command[1]}`] ?? '停';
/** The goal is only a hint for the planner's row hysteresis; an old one means nothing. */
const GOAL_MEMORY_MS = 1500;
type PreviewResult = { readonly kind: 'depth'; readonly depth: DepthEstimate } | { readonly kind: 'route'; readonly view: TargetRouteView };

export function DepthPreview({ deviceId, active, avoidanceConfig, onAvoidanceConfigChange, backend: controlledBackend, onBackendChange, feetMarker: controlledFeet, onFeetChange, engine, groundSource = DEFAULT_GROUND_SOURCE }: {
  deviceId: string;
  active: boolean;
  avoidanceConfig?: AvoidanceConfig;
  onAvoidanceConfigChange?: (config: AvoidanceConfig) => void;
  backend?: DepthBackend;
  onBackendChange?: (backend: DepthBackend) => void;
  /** Character feet the user marked; owned by the caller when the run needs it. */
  feetMarker?: readonly [number, number] | null;
  onFeetChange?: (feet: readonly [number, number]) => void;
  /** While the engine follows a route it owns the frame: show its depth and route, infer nothing here. */
  engine?: TargetRouteView | null;
  /** Where the preview route takes its ground from; the same choice the run uses. */
  groundSource?: GroundSource;
}) {
  const [running, setRunning] = useState(false);
  const [routeEnabled, setRouteEnabled] = useState(true);
  const [markingFeet, setMarkingFeet] = useState(false);
  const [localFeet, setLocalFeet] = useState<readonly [number, number] | null>(null);
  const feetMarker = controlledFeet === undefined ? localFeet : controlledFeet;
  // The route needs the feet the user marked; there is no default to fall back on.
  const feet = useRef<readonly [number, number] | null>(null);
  useEffect(() => { feet.current = feetMarker ?? null; }, [feetMarker]);
  const lastGoal = useRef<{ goal: readonly [number, number]; at: number } | null>(null);
  const groundSourceRef = useRef(groundSource);
  useEffect(() => { groundSourceRef.current = groundSource; lastGoal.current = null; }, [groundSource]);
  const engineActive = engine !== undefined;
  // Layout phase, so the loop effect's (passive) cleanup already sees a hand-over to the engine.
  const handover = useRef(engineActive);
  useLayoutEffect(() => { handover.current = engineActive; }, [engineActive]);
  const engineShown = useMemo(() => engine ? engineFrame(engine) : null, [engine]);
  // The engine's route for the frame being previewed (not running): same planner as a run.
  const [previewView, setPreviewView] = useState<{ view: TargetRouteView; configKey: string } | null>(null);
  const previewFrame = useMemo(() => previewView ? engineFrame(previewView.view) : null, [previewView]);
  const [routeError, setRouteError] = useState<string | null>(null);
  const routeRef = useRef(false);
  const [routeFresh, setRouteFresh] = useState(false);
  const routeExpiry = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (routeExpiry.current) clearTimeout(routeExpiry.current); }, []);
  useEffect(() => { routeRef.current = routeEnabled; }, [routeEnabled]);
  const [gridVisible, setGridVisible] = useState(false);
  const [showRoi, setShowRoi] = useState(true);
  const [showMask, setShowMask] = useState(true);
  const [localBackend, setLocalBackend] = useState<DepthBackend>('auto');
  const backend = controlledBackend ?? localBackend;
  const setBackend = onBackendChange ?? setLocalBackend;
  const [result, setResult] = useState<{ depth: DepthEstimate; configKey: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const model = useDepthModel(active);
  const canvas = useRef<HTMLCanvasElement>(null);
  const ready = useSessionStore((state) => Boolean(state.ready[deviceId]));
  const availabilityKey = `${deviceId}:${active}:${ready}`;
  const [previousAvailability, setPreviousAvailability] = useState(availabilityKey);
  // Returning to an available viewport still requires a fresh explicit start.
  if (previousAvailability !== availabilityKey) {
    setPreviousAvailability(availabilityKey);
    setRunning(false);
    setResult(null);
    setPreviewView(null);
  }
  const [localConfig, setLocalConfig] = useState(defaultAvoidance);
  const config = avoidanceConfig ?? localConfig;
  const setConfig = onAvoidanceConfigChange ?? setLocalConfig;
  const [editing, setEditing] = useState<'roi' | 'mask' | null>(null);
  const resolution = useSessionStore(state => state.frames[deviceId]?.resolution);
  const frameImage = useSessionStore(state => state.frames[deviceId]?.imageUrl);
  const imageWidth = previewFrame?.depth.width ?? result?.depth.width ?? resolution?.[0] ?? 1;
  const imageHeight = previewFrame?.depth.height ?? result?.depth.height ?? resolution?.[1] ?? 1;
  const configRef = useRef(config);
  useEffect(() => { configRef.current = config; }, [config]);
  useEffect(() => {
    // The engine's own run is the single user of the depth/segmentation workers.
    if (!active || !running || !ready || engineActive) return;
    let cancelled = false;
    let estimatedConfigKey = '';
    let nextRouteError: string | null = null;
    let capturedAt = 0;
    const loop = createDepthPreviewLoop({
      getFrame: () => {
        const frame = useSessionStore.getState().frames[deviceId];
        if (!frame?.imageUrl) return null;
        return { key: `${frame.ts}:${frame.index}`, image: frame.imageUrl };
      },
      estimate: frameUrl => {
        const snapshot = depthPreviewFrame(deviceId, frameUrl);
        void snapshot.catch(() => undefined);
        const task = pendingEstimate.catch(() => undefined).then(async () => {
          if (cancelled) throw new Error('预览已停止');
          // Native snapshot avoids object URLs being revoked by the video stream.
          const image = await snapshot;
          if (cancelled) throw new Error('预览已停止');
          if (!image) throw new Error('当前设备没有可用画面');
          const requestedConfig = configRef.current;
          estimatedConfigKey = JSON.stringify(requestedConfig);
          capturedAt = performance.now();
          nextRouteError = null;
          if (routeRef.current) {
            // Read the saved segmentation config now: it can change in its own panel at any time.
            const built = buildRouteFollow(deviceId, feet.current, groundSourceRef.current);
            if ('routeFollow' in built) {
              const remembered = lastGoal.current && Date.now() - lastGoal.current.at <= GOAL_MEMORY_MS ? lastGoal.current.goal : undefined;
              try {
                const view = await navRoutePreview({ image, routeFollow: built.routeFollow, avoidance: { backend, config: requestedConfig }, ...(remembered ? { previousGoal: remembered } : {}) });
                return { kind: 'route', view } satisfies PreviewResult;
              } catch (reason) { nextRouteError = messageOf(reason); }
            } else nextRouteError = built.error;
          }
          // Depth and the avoidance overlay still work without a route (e.g. no feet marked yet).
          const depth = await depthEstimate(image, 256, undefined, 280, backend, 'png', requestedConfig);
          return { kind: 'depth', depth } satisfies PreviewResult;
        });
        pendingEstimate = task;
        return task;
      },
      onResult: (value) => {
        try {
          if (value.kind === 'depth' && !value.depth.image) decodeDepth(value.depth.depth, value.depth.width, value.depth.height);
          if (estimatedConfigKey !== JSON.stringify(configRef.current)) return;
          if (value.kind === 'route') {
            setPreviewView({ view: value.view, configKey: estimatedConfigKey });
            setResult(null);
            lastGoal.current = value.view.goal && value.view.status === 'ok' ? { goal: value.view.goal, at: Date.now() } : null;
          } else {
            setResult({ depth: value.depth, configKey: estimatedConfigKey });
            setPreviewView(null);
            lastGoal.current = null;
          }
          if (routeExpiry.current) clearTimeout(routeExpiry.current);
          const remaining = 2500 - (performance.now() - capturedAt);
          setRouteFresh(remaining > 0);
          routeExpiry.current = setTimeout(() => setRouteFresh(false), Math.max(0, remaining));
          setRouteError(routeRef.current ? nextRouteError : null);
        } catch (reason) { setError(messageOf(reason)); setRunning(false); }
      },
      isTransient: isBusyError,
      onError: (reason) => { setError(messageOf(reason)); setRunning(false); },
    });
    return () => {
      cancelled = true;
      loop.stop();
      // Serialize release with inference and future starts, so a stale cleanup
      // cannot kill the next preview and stopped previews release VRAM/RAM.
      // Not when the engine takes over: releasing would kill the depth worker it is about to use.
      if (!handover.current) pendingEstimate = pendingEstimate.catch(() => undefined).then(() => depthRelease()).catch(() => undefined);
    };
  }, [active, running, ready, deviceId, backend, engineActive]);
  useEffect(() => {
    if (!result || result.depth.image || !canvas.current) return;
    try {
      const { depth } = result;
      const values = decodeDepth(depth.depth, depth.width, depth.height);
      const context = canvas.current.getContext('2d');
      if (!context) return;
      canvas.current.width = depth.width;
      canvas.current.height = depth.height;
      const pixels = context.createImageData(depth.width, depth.height);
      for (let index = 0; index < values.length; index += 1) {
        const value = Math.round(Math.max(0, Math.min(1, values[index] ?? 0)) * 255);
        pixels.data[index * 4] = value;
        pixels.data[index * 4 + 1] = value;
        pixels.data[index * 4 + 2] = value;
        pixels.data[index * 4 + 3] = 255;
      }
      context.putImageData(pixels, 0, 0);
    } catch { /* Results are validated before publication. */ }
  }, [result]);
  // Engine frame wins while it runs: what is drawn is what is steering, not a second guess.
  const previewing = !engineActive && routeEnabled ? previewFrame : null;
  const shown = engineShown ? { depth: engineShown.depth, configKey: JSON.stringify(config) }
    : previewing && previewView ? { depth: previewing.depth, configKey: previewView.configKey } : result;
  const currentResult = shown?.configKey === JSON.stringify(config) ? shown : null;
  const shownRoute = engineShown ? (engineShown.fresh ? engineShown.route : null) : (active && running && previewing && routeFresh ? previewing.route : null);
  const goalFrame = engineShown ?? (currentResult && previewing && routeFresh ? previewing : null);
  // Why the engine is not moving (or why its route is not drawn), in one line.
  const engineStatus = !engineShown || !engine ? null : controlSummary(engine) ?? (engineShown.route.status !== 'ok' ? engineShown.route.reason || '没有可走的路线' : !engineShown.fresh ? '路线感知已过期' : null);
  const timings = engine?.timings ?? (previewing && previewView ? previewView.view.timings : null);
  const toolsActive = active && !engineActive;
  return (
    <div className="relative isolate min-h-0 min-w-0 flex-1 overflow-hidden bg-black" data-testid="depth-preview">
        {!shown && editing && frameImage ? <img src={frameImage} alt="深度区域编辑参考画面" draggable={false} className="pointer-events-none absolute inset-0 size-full object-contain" /> : null}
        {shown?.depth.image ? <img src={shown.depth.image} alt="相对深度图，亮处近、暗处远" draggable={false} className="absolute inset-0 size-full object-contain" /> : null}
        <canvas ref={canvas} aria-label="相对深度图，亮处近、暗处远" className="absolute inset-0 size-full object-contain" hidden={!shown || Boolean(shown.depth.image)} />
        {currentResult?.depth.avoidanceImage ? <img src={currentResult.depth.avoidanceImage} alt="避障判定：红色近障，黄色预警" draggable={false} className="pointer-events-none absolute inset-0 size-full object-contain opacity-60" /> : null}
        {shown && gridVisible ? <DepthDistanceOverlay depth={shown.depth} /> : null}
        {shown && !editing ? <AvoidanceOverlay config={config} width={shown.depth.width} height={shown.depth.height} showRoi={showRoi} showMask={showMask} /> : null}
        {currentResult && shownRoute && !editing ? <DepthRouteOverlay route={shownRoute} width={currentResult.depth.width} height={currentResult.depth.height} /> : null}
        {goalFrame?.route.goal ? <svg aria-label="路线终点" viewBox={`0 0 ${goalFrame.depth.imageWidth} ${goalFrame.depth.imageHeight}`} preserveAspectRatio="xMidYMid meet" className="pointer-events-none absolute inset-0 z-10 size-full">
          <circle cx={goalFrame.route.goal[0] * goalFrame.depth.imageWidth} cy={goalFrame.route.goal[1] * goalFrame.depth.imageHeight} r={goalFrame.depth.imageWidth * .008} fill="none" stroke="#17defe" strokeWidth={2} vectorEffect="non-scaling-stroke" />
        </svg> : null}
        {active && editing ? <DepthRegionEditor config={config} onConfig={setConfig} width={imageWidth} height={imageHeight} mode={editing} onDone={() => setEditing(null)} /> : null}
      <DepthViewportTools active={toolsActive} ready={ready} running={running} backend={backend}
        showRoi={showRoi} showMask={showMask} onToggleRoi={() => setShowRoi(value => !value)} onToggleMask={() => setShowMask(value => !value)}
        gridVisible={gridVisible} onToggleGrid={() => setGridVisible(value => !value)}
        routeEnabled={routeEnabled} onToggleRoute={() => {
          // Turning the route on asks for the start point; with a point already set a click turns it off.
          if (routeEnabled && markingFeet) { setMarkingFeet(false); return; }
          const enable = !routeEnabled || !feetMarker;
          routeRef.current = enable; setRouteEnabled(enable); setMarkingFeet(enable); setPreviewView(null); setRouteError(null);
        }}
        config={config} onConfig={setConfig} editing={toolsActive ? editing : null} onEditing={setEditing}
        onToggle={() => { setError(null); setPreviewView(null); setRouteError(null); setRunning(value => !value); }}
        onBackend={value => { setRunning(false); setResult(null); setPreviewView(null); setError(null); setBackend(value); }}
        missingModel={model.missing} runtimeMissing={model.runtimeMissing} importingModel={model.importing} onImportModel={() => void model.importModel()} />
      {(routeEnabled || engineActive) && feetMarker && <svg aria-label="人物起点标记" viewBox={`0 0 ${imageWidth} ${imageHeight}`} preserveAspectRatio="xMidYMid meet" className="pointer-events-none absolute inset-0 z-10 size-full">
        <circle cx={feetMarker[0] * imageWidth} cy={feetMarker[1] * imageHeight} r={imageWidth * .009} fill="#079eff" stroke="white" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
        {!engineActive && !markingFeet ? <circle aria-label="拖动人物起点" cx={feetMarker[0] * imageWidth} cy={feetMarker[1] * imageHeight} r={imageWidth * .02} fill="transparent" pointerEvents="all" className="cursor-grab touch-none active:cursor-grabbing"
          onPointerDown={event => { event.stopPropagation(); event.currentTarget.setPointerCapture(event.pointerId); }}
          onPointerMove={event => {
            if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
            const svg = event.currentTarget.ownerSVGElement;
            const point = svg && regionPointer(event.clientX, event.clientY, svg.getBoundingClientRect(), imageWidth, imageHeight, true);
            if (point) (onFeetChange ?? setLocalFeet)([point.x, point.y]);
          }}
          onPointerUp={event => { event.currentTarget.releasePointerCapture(event.pointerId); setPreviewView(null); }} /> : null}
        <text x={feetMarker[0] * imageWidth} y={feetMarker[1] * imageHeight - imageWidth * .016} textAnchor="middle" fill="white" stroke="#07131e" strokeWidth={2} paintOrder="stroke" fontSize={imageWidth * .018}>起点</text>
      </svg>}
      {markingFeet && <svg aria-label="人物脚底标记画面" className="absolute inset-0 z-10 size-full cursor-crosshair" onPointerDown={event => {
        const point = regionPointer(event.clientX, event.clientY, event.currentTarget.getBoundingClientRect(), imageWidth, imageHeight);
        if (!point) return;
        (onFeetChange ?? setLocalFeet)([point.x, point.y]); setPreviewView(null); setMarkingFeet(false);
      }} />}
      {engine !== undefined && engineStatus ? <p role="status" className="pointer-events-none absolute bottom-8 left-2 right-2 bg-panel px-2 py-1 text-badge text-warn">{engineStatus}</p> : null}
      {!engineActive && routeEnabled && running && (routeError || previewing && (previewing.route.status !== 'ok' || !routeFresh)) ? <p role="status" className="pointer-events-none absolute bottom-8 left-2 right-2 bg-panel px-2 py-1 text-badge text-dim">{routeError || (previewing && previewing.route.status !== 'ok' ? previewing.route.reason || '没有可走的路线' : '路线感知已过期')}</p> : null}
      <div className="pointer-events-none absolute bottom-2 left-2 right-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-badge text-dim">
        <span>{!ready ? '设备未连接' : model.runtimeMissing ? '引擎缺少 onnxruntime' : model.missing ? '未导入深度模型' : engineActive ? '引擎运行' : active && running ? '运行中' : '已停止'}</span>
        {engine ? <span aria-label="当前按键" className="tabular-nums">按键 {commandArrow(engine.command)}</span> : null}
        {timings ? <span aria-label="引擎耗时" className="tabular-nums">深度 {timings.depthMs} · 分割 {timings.segmentationMs}{timings.segmentationWaitMs >= 20 ? ` (+${timings.segmentationWaitMs} 排队)` : ''} · 规划 {timings.planMs} · 周期 {timings.cycleMs ?? '–'} ms</span> : null}
        <div aria-label="深度颜色图例" className="flex gap-2"><span className="text-red-400">近障</span><span className="text-amber-300">预警</span></div>
      </div>
      {error || model.error ? <p role="alert" className="absolute bottom-8 left-2 right-2 bg-panel px-2 py-1 text-badge text-err">{error ?? model.error}</p> : null}
    </div>
  );
}