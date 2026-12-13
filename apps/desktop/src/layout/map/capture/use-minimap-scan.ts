/** Capture orchestration; sessions stay bound to their original device until saved/discarded. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { messageOf } from '@/lib/errors';
import {
  captureNavFrame, createNavMap, type NavCaptureProfile, navScanCancel, navScanPause,
  navScanStart, navScanStatus, navScanStop, type NavScanStatus,
} from '@/lib/rpc';
import { useNavigationStore } from '@/stores/navigation.store';
import type { NormRect } from '@/types';

const POLL_MS = 100;
const WORLD_MAP_ROI: NormRect = [0.02, 0.12, 0.78, 0.66];

export type MinimapScanOperation = 'pick-roi' | 'start' | 'capture' | 'pause' | 'resume' | 'save' | 'cancel' | 'preview';

export interface MinimapScanState {
  readonly profile: NavCaptureProfile;
  readonly setProfile: (profile: NavCaptureProfile) => void;
  readonly capture: () => Promise<void>;
  readonly roi: NormRect | null;
  readonly roiPreview: string | null;
  readonly scanning: boolean;
  readonly sourceDeviceId: string | null;
  readonly sourceRoi: NormRect | null;
  readonly status: NavScanStatus | null;
  readonly name: string;
  readonly busy: boolean;
  readonly operation: MinimapScanOperation | null;
  readonly error: string;
  readonly pickRoi: () => Promise<NormRect | null>;
  readonly setName: (name: string) => void;
  readonly start: (baseMapId?: string) => Promise<void>;
  readonly stop: () => Promise<void>;
  readonly cancel: () => Promise<void>;
  readonly togglePause: () => Promise<void>;
  readonly refreshPreview: () => Promise<void>;
  readonly dismissError: () => void;
  readonly showCaptureFrame: boolean;
  readonly setShowCaptureFrame: (show: boolean) => void;
  readonly minOverlap: number;
  readonly setMinOverlap: (value: number) => void;
  readonly matchThreshold: number;
  readonly setMatchThreshold: (value: number) => void;
  readonly previewDisplayed: (scanId: string, placed: number) => void;
}

interface MinimapScanOptions {
  readonly deviceId: string | null;
  readonly defaultName: string;
  readonly projectId?: string;
  readonly active?: boolean;
  readonly onSaved: (mapId: string) => void | Promise<void>;
  readonly onExit: () => void;
  readonly onStarted?: () => void;
}

export function useMinimapScan(options: MinimapScanOptions): MinimapScanState {
  const { deviceId, defaultName, projectId } = options;
  const [showCaptureFrame, setShowCaptureFrame] = useState(true);
  const [minOverlap, setMinOverlapState] = useState(.25);
  const overlapRef = useRef(.25);
  const setMinOverlap = useCallback((value: number) => {
    if (!Number.isFinite(value) || value < .1 || value > .9) return;
    overlapRef.current = value;
    setMinOverlapState(value);
  }, []);
  const [matchThreshold, setMatchThresholdState] = useState(0.5);
  const thresholdRef = useRef(0.5);
  const setMatchThreshold = useCallback((value: number) => {
    if (!Number.isFinite(value) || value < .3 || value > .9) return;
    thresholdRef.current = value;
    setMatchThresholdState(value);
  }, []);
  const [profile, setProfileState] = useState<NavCaptureProfile>('manual');
  const [pickedRoi, setPickedRoi] = useState<NormRect | null>(null);
  const [roiPreview, setRoiPreview] = useState<string | null>(null);
  const [scanId, setScanId] = useState<string | null>(null);
  const [sourceDeviceId, setSourceDeviceId] = useState<string | null>(null);
  const [sourceRoi, setSourceRoi] = useState<NormRect | null>(null);
  const [status, setStatus] = useState<NavScanStatus | null>(null);
  const [name, setNameState] = useState(defaultName);
  const [operation, setOperation] = useState<MinimapScanOperation | null>(null);
  const busy = operation !== null;
  const [error, setError] = useState('');
  const [pollError, setPollError] = useState('');
  const [pollRevision, setPollRevision] = useState(0);
  const [previewRevision, setPreviewRevision] = useState(0);
  const nameTouched = useRef(false);
  const mounted = useRef(false);
  const busyRef = useRef<{ token: symbol; kind: MinimapScanOperation } | null>(null);
  const pickerRequest = useRef<Promise<NormRect | null> | null>(null);
  const scanIdRef = useRef<string | null>(null);
  const statusRef = useRef<NavScanStatus | null>(null);
  const displayed = useRef<{ scanId: string; placed: number } | null>(null);
  const previewDisplayed = useCallback((id: string, placed: number) => {
    if (scanIdRef.current !== id) return;
    displayed.current = { scanId: id, placed };
  }, []);
  const context = useRef(0);
  const previewRequest = useRef(0);
  const pollEpoch = useRef(0);
  const pollInFlight = useRef(false);
  const operationError = useRef(false);
  const dismissedStatusError = useRef<string | null>(null);
  const latest = useRef(options);
  useLayoutEffect(() => { latest.current = options; });

  const report = useCallback((cause: unknown) => {
    operationError.current = true;
    if (mounted.current) setError(messageOf(cause));
  }, []);
  const dismissError = useCallback(() => {
    operationError.current = false;
    dismissedStatusError.current = statusRef.current?.error ?? null;
    setError(''); setPollError('');
  }, []);
  const applyStatusError = useCallback((next: NavScanStatus) => {
    if (!next.error) dismissedStatusError.current = null;
    if (!operationError.current) {
      setError(next.error && next.error !== dismissedStatusError.current ? next.error : '');
    }
  }, []);
  const acquire = useCallback((kind: MinimapScanOperation) => {
    if (!mounted.current || busyRef.current) return null;
    const token = Symbol(kind);
    busyRef.current = { token, kind };
    setOperation(kind);
    operationError.current = false;
    setError('');
    return token;
  }, []);
  const release = useCallback((token: symbol) => {
    if (busyRef.current?.token !== token) return;
    busyRef.current = null;
    if (mounted.current) setOperation(null);
  }, []);
  const cancelPicker = useCallback(() => {
    const request = pickerRequest.current;
    pickerRequest.current = null;
    if (request) useNavigationStore.getState().cancelRoiPick(request);
  }, []);
  const valid = useCallback((version: number) => mounted.current && context.current === version, []);

  useLayoutEffect(() => {
    mounted.current = true;
    const generation = context;
    const previewGeneration = previewRequest;
    const pollingGeneration = pollEpoch;
    return () => {
      mounted.current = false;
      cancelPicker();
      busyRef.current = null;
      generation.current++;
      previewGeneration.current++;
      pollingGeneration.current++;
      const current = scanIdRef.current;
      scanIdRef.current = null;
      if (current) void navScanCancel(current).catch(() => undefined);
    };
  }, [cancelPicker]);

  useLayoutEffect(() => {
    context.current++;
    cancelPicker();
    // Source-bound requests may settle later; they no longer own this context.
    // Live session operations remain bound to the original scan across device changes.
    const pending = busyRef.current;
    if (pending && !['save', 'cancel', 'pause', 'resume'].includes(pending.kind)) release(pending.token);
    previewRequest.current++;
    operationError.current = false;
    dismissedStatusError.current = null;
    // Reset before paint: device/mode changes must never expose a previous source's ROI.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPickedRoi(null);
    setRoiPreview(null);
    setError('');
  }, [cancelPicker, deviceId, profile, projectId, release]);

  const roi = pickedRoi ?? (profile === 'world-map' ? WORLD_MAP_ROI : null);
  const roiKey = JSON.stringify(roi);
  const overlayDevice = scanId ? sourceDeviceId : deviceId;
  const overlayRoi = scanId ? sourceRoi : roi;
  useEffect(() => {
    if (options.active === false) return;
    const store = useNavigationStore.getState();
    const overlay = showCaptureFrame && overlayDevice && overlayRoi ? { deviceId: overlayDevice, roi: overlayRoi } : null;
    store.setCaptureOverlay(overlay);
    return () => {
      if (useNavigationStore.getState().captureOverlay === overlay) store.setCaptureOverlay(null);
    };
  }, [showCaptureFrame, overlayDevice, overlayRoi, options.active]);
  const setProfile = useCallback((next: NavCaptureProfile) => {
    // An existing session must not silently turn into a scan of another source/mode.
    if (busyRef.current || scanIdRef.current) return;
    setProfileState(next);
  }, []);

  const loadPreview = useCallback(async (selected: NormRect, version: number): Promise<void> => {
    if (!deviceId) return;
    const request = ++previewRequest.current;
    try {
      const shot = await (profile === 'manual' ? captureNavFrame(deviceId, selected) : captureNavFrame(deviceId, selected, profile));
      if (valid(version) && previewRequest.current === request) setRoiPreview(shot.image);
    } catch (cause) {
      if (valid(version) && previewRequest.current === request) report(cause);
    }
  }, [deviceId, profile, report, valid]);

  useEffect(() => {
    // A changed ROI invalidates its displayed image immediately, before the next capture returns.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setRoiPreview(null);
    if (!deviceId || roiKey === 'null') return;
    const generation = previewRequest;
    void loadPreview(JSON.parse(roiKey) as NormRect, context.current);
    return () => { generation.current++; };
  }, [deviceId, roiKey, loadPreview, previewRevision]);

  const refreshPreview = useCallback(async (): Promise<void> => {
    if (!deviceId || !roi || scanIdRef.current) return;
    const token = acquire('preview');
    if (!token) return;
    try { await loadPreview(roi, context.current); } finally { release(token); }
  }, [acquire, deviceId, loadPreview, release, roi]);

  useEffect(() => {
    if (!nameTouched.current) setNameState(defaultName);
  }, [defaultName]);
  const setName = useCallback((next: string) => {
    nameTouched.current = true;
    setNameState(next);
  }, []);

  const pickRoi = useCallback(async (): Promise<NormRect | null> => {
    if (scanIdRef.current) return null;
    const token = acquire('pick-roi');
    if (!token) return null;
    const version = context.current;
    try {
      if (!deviceId) { setError('没有已连接的设备'); return null; }
      const request = useNavigationStore.getState().requestRoiPick();
      pickerRequest.current = request;
      const picked = await request;
      if (pickerRequest.current === request) pickerRequest.current = null;
      if (!valid(version) || !picked) return null;
      setPickedRoi(picked);
      setPreviewRevision((revision) => revision + 1);
      // Capture regions may contain a full world map; never persist them as localization ROIs.
      // The ROI effect loads the preview, using the same device/mode generation.
      return picked;
    } catch (cause) {
      if (valid(version)) report(cause);
      return null;
    } finally { release(token); }
  }, [acquire, deviceId, release, report, valid]);

  const start = useCallback(async (baseMapId?: string): Promise<void> => {
    if (scanIdRef.current) return;
    const token = acquire('start');
    if (!token) return;
    const version = context.current;
    try {
      if (!deviceId) { setError('没有已连接的设备'); return; }
      if (!roi) { setError('请先框选小地图区域'); return; }
      const started = await navScanStart(deviceId, roi, profile, projectId, thresholdRef.current, overlapRef.current, baseMapId);
      if (!valid(version)) {
        // Recovery never owns the old result: changing context must not discard it.
        if (!started.resumed) await navScanCancel(started.scanId);
        return;
      }
      statusRef.current = null;
      dismissedStatusError.current = null;
      setStatus(null);
      scanIdRef.current = started.scanId;
      setSourceDeviceId(started.deviceId ?? deviceId);
      setSourceRoi(started.roi ?? roi);
      setScanId(started.scanId);
      setPollError('');
      latest.current.onStarted?.();
    } catch (cause) {
      if (valid(version)) report(cause);
    } finally { release(token); }
  }, [acquire, deviceId, profile, release, report, roi, valid, projectId]);

  const capture = useCallback(async (): Promise<void> => {
    if (!deviceId || !roi || scanIdRef.current) return;
    const token = acquire('capture');
    if (!token) return;
    const version = context.current;
    try {
      const shot = await captureNavFrame(deviceId, roi, profile);
      if (!valid(version)) return;
      const saved = await createNavMap(name.trim() || latest.current.defaultName, shot.image, projectId);
      if (valid(version)) await latest.current.onSaved(saved.map.id);
    } catch (cause) {
      if (valid(version)) report(cause);
    } finally { release(token); }
  }, [acquire, deviceId, name, profile, release, report, roi, valid, projectId]);

  // Each request schedules its successor only after it settles; cleanup also rejects in-flight replies.
  useEffect(() => {
    if (!scanId) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const epoch = pollEpoch.current;
    const current = () => !disposed && mounted.current && scanIdRef.current === scanId && pollEpoch.current === epoch;
    const tick = async (): Promise<void> => {
      if (!current()) return;
      if (pollInFlight.current) {
        if (current()) timer = setTimeout(() => { void tick(); }, POLL_MS);
        return;
      }
      pollInFlight.current = true;
      try {
        const receipt = displayed.current;
        const next = await navScanStatus(scanId, receipt?.scanId === scanId ? receipt.placed : undefined, thresholdRef.current, overlapRef.current);
        if (!current()) return;
        const shown = next.preview ? next : { ...next, preview: statusRef.current?.preview ?? null };
        statusRef.current = shown;
        setStatus(shown);
        setPollError('');
        applyStatusError(next);
      } catch (cause) {
        if (current()) setPollError(messageOf(cause));
      } finally {
        pollInFlight.current = false;
        if (current()) timer = setTimeout(() => { void tick(); }, POLL_MS);
      }
    };
    void tick();
    return () => { disposed = true; clearTimeout(timer); };
  }, [applyStatusError, pollRevision, scanId]);

  const clearSession = useCallback(() => {
    scanIdRef.current = null;
    statusRef.current = null;
    if (!mounted.current) return;
    setScanId(null);
    setStatus(null);
    setSourceDeviceId(null);
    setSourceRoi(null);
    setPollError('');
  }, []);
  const resumePolling = useCallback(() => {
    if (mounted.current) setPollRevision((revision) => revision + 1);
  }, []);

  const stop = useCallback(async (): Promise<void> => {
    const current = scanIdRef.current;
    if (!current) return;
    const token = acquire('save');
    if (!token) return;
    pollEpoch.current++;
    try {
      const saved = await navScanStop(current, name.trim() || latest.current.defaultName);
      // Saving succeeded: a failing refresh must not permit a second save of the same scan.
      clearSession();
      if (mounted.current) await latest.current.onSaved(saved.map.id);
    } catch (cause) { report(cause); }
    finally { resumePolling(); release(token); }
  }, [acquire, clearSession, name, release, report, resumePolling]);

  const cancel = useCallback(async (): Promise<void> => {
    const token = acquire('cancel');
    if (!token) return;
    pollEpoch.current++;
    try {
      const current = scanIdRef.current;
      if (current) await navScanCancel(current);
      clearSession();
      if (mounted.current) latest.current.onExit();
    } catch (cause) { report(cause); }
    finally { resumePolling(); release(token); }
  }, [acquire, clearSession, release, report, resumePolling]);

  const togglePause = useCallback(async (): Promise<void> => {
    const current = scanIdRef.current;
    if (!current) return;
    const previous = statusRef.current;
    const paused = previous?.paused ?? previous?.state === 'paused';
    const token = acquire(paused ? 'resume' : 'pause');
    if (!token) return;
    pollEpoch.current++;
    try {
      const next = await navScanPause(current, !paused);
      if (mounted.current && scanIdRef.current === current) {
        const shown = next.preview ? next : { ...next, preview: statusRef.current?.preview ?? null };
        statusRef.current = shown;
        setStatus(shown);
        applyStatusError(next);
      }
    } catch (cause) { report(cause); }
    finally { resumePolling(); release(token); }
  }, [acquire, applyStatusError, release, report, resumePolling]);

  return {
    profile, setProfile, capture, roi, roiPreview, scanning: scanId !== null, sourceDeviceId, sourceRoi,
    status, name, busy, operation, error: error || pollError, pickRoi, setName, start, stop, cancel, togglePause,
    refreshPreview, dismissError, previewDisplayed, matchThreshold, setMatchThreshold, minOverlap, setMinOverlap, showCaptureFrame, setShowCaptureFrame,
  };
}
