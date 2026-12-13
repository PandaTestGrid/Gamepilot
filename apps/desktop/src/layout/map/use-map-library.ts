/**
 * 地图库状态：地图列表 / 当前地图 / 处理预览 / waypoint。
 *
 * RPC 全部落在 `lib/rpc/nav.ts`；这里只管界面状态、防抖保存和错误文案。
 * 处理参数与 waypoint 改动都是「先改本地、再防抖落盘」，切地图前先 flush。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import {
  DEFAULT_NAV_FACING,
  DEFAULT_NAV_PROCESSING,
  deleteNavMap,
  listNavMaps,
  loadNavMap,
  previewNavMap,
  saveNavMap,
  type NavMap,
  type NavMapSummary,
  type NavProcessing,
  type NavFacingConfig,
  type NavSavePatch,
  type NavWaypoint,
} from '@/lib/rpc';
import { messageOf } from '@/lib/errors';

const PREVIEW_DEBOUNCE_MS = 180;
const SAVE_DEBOUNCE_MS = 400;

/** The document-tab layout is UI state; map data remains persisted by the engine. */
const TAB_STATE_PREFIX = 'gamepilot.navigation.tabs.v1.';
interface NavigationTabState { readonly closed: readonly string[]; readonly active?: string; readonly initialized?: boolean; }

export function loadNavigationTabState(projectId: string): NavigationTabState {
  try {
    const raw = window.localStorage.getItem(`${TAB_STATE_PREFIX}${projectId}`);
    if (!raw) return { closed: [] };
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return { closed: [] };
    const value = parsed as { closed?: unknown; active?: unknown };
    return {
      closed: Array.isArray(value.closed) ? value.closed.filter((id): id is string => typeof id === 'string' && id.length > 0) : [],
      active: typeof value.active === 'string' && value.active.length > 0 ? value.active : undefined,
      initialized: Array.isArray(value.closed),
    };
  } catch { return { closed: [] }; }
}

export function saveNavigationTabState(projectId: string, state: NavigationTabState): void {
  try { window.localStorage.setItem(`${TAB_STATE_PREFIX}${projectId}`, JSON.stringify(state)); } catch { /* storage may be disabled */ }
}

export interface MapLibraryState {
  readonly maps: readonly NavMapSummary[];
  readonly closedMapIds: ReadonlySet<string>;
  readonly setClosedMapIds: (ids: ReadonlySet<string>) => void;
  readonly map: NavMap | null;
  readonly preview: string;
  readonly processing: NavProcessing;
  readonly waypoints: readonly NavWaypoint[];
  readonly busy: boolean;
  readonly error: string;
  readonly selectMap: (id: string, options?: { readonly throwOnError?: boolean }) => Promise<void>;
  readonly closeCurrentMap: () => Promise<void>;
  readonly flush: () => Promise<void>;
  readonly refresh: (preferId?: string) => Promise<void>;
  readonly removeMap: () => Promise<void>;
  readonly changeProcessing: (patch: Partial<NavProcessing>) => void;
  /** 把小地图选区记进当前地图：朝向 / 定位 都靠它裁小地图。 */
  readonly saveMinimapRoi: (roi: readonly [number, number, number, number]) => void;
  /** 改朝向配置（箭头颜色 / 半径 / 偏移 / 方向），防抖落盘。 */
  readonly saveFacing: (patch: Partial<NavFacingConfig>) => void;
  readonly addWaypoint: (x: number, y: number) => void;
  readonly moveWaypoint: (id: string, x: number, y: number) => void;
  readonly deleteWaypoint: (id: string) => void;
  readonly renameWaypoint: (id: string, name: string) => void;
  readonly dismissError: () => void;
}

function newWaypointId(): string {
  const api = globalThis.crypto;
  if (api && typeof api.randomUUID === 'function') return `wp-${api.randomUUID()}`;
  return `wp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * `single` makes the hook serve one document: it loads exactly `preferredMapId` (or nothing for a
 * map that does not exist yet) and ignores the saved tab layout, which only applies to a whole library.
 */
export function useMapLibrary(projectId = 'default', preferredMapId?: string, options: { readonly single?: boolean } = {}): MapLibraryState {
  const single = options.single ?? false;
  const [maps, setMaps] = useState<readonly NavMapSummary[]>([]);
  const [closedMapIds, setClosedIds] = useState<ReadonlySet<string>>(() => new Set(loadNavigationTabState(projectId).closed));
  const closedIdsRef = useRef(closedMapIds);
  const [map, setMap] = useState<NavMap | null>(null);
  const [preview, setPreview] = useState('');
  const [processing, setProcessing] = useState<NavProcessing>(DEFAULT_NAV_PROCESSING);
  const [waypoints, setWaypoints] = useState<readonly NavWaypoint[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const mapIdRef = useRef<string | null>(null);
  const processingRef = useRef<NavProcessing>(DEFAULT_NAV_PROCESSING);
  const waypointsRef = useRef<readonly NavWaypoint[]>([]);
  const pendingPatchRef = useRef<NavSavePatch>({});
  const editRevisionRef = useRef(0);
  const selectionRevisionRef = useRef(0);
  const previewRevisionRef = useRef(0);
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const saveTimerRef = useRef<number | undefined>(undefined);
  const previewTimerRef = useRef<number | undefined>(undefined);

  const setClosedMapIds = useCallback((ids: ReadonlySet<string>) => {
    closedIdsRef.current = ids;
    setClosedIds(ids);
    saveNavigationTabState(projectId, { closed: [...ids], active: mapIdRef.current ?? undefined });
  }, [projectId]);

  const report = useCallback((cause: unknown) => setError(messageOf(cause)), []);
  const dismissError = useCallback(() => setError(''), []);

  /** 把挂起的改动立即落盘（切地图 / 卸载前必须调用，否则最后 400ms 的改动会丢）。 */
  const flushPending = useCallback(async (): Promise<void> => {
    if (saveTimerRef.current !== undefined) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = undefined;
    }
    const operation = saveQueueRef.current.catch(() => undefined).then(async () => {
      const id = mapIdRef.current;
      const patch = pendingPatchRef.current;
      const revision = editRevisionRef.current;
      pendingPatchRef.current = {};
      if (!id || Object.keys(patch).length === 0) return;
      try {
        const result = await saveNavMap(id, patch);
        if (mapIdRef.current === id && editRevisionRef.current === revision) setMap(result.map);
      } catch (cause) {
        if (mapIdRef.current === id) pendingPatchRef.current = { ...patch, ...pendingPatchRef.current };
        report(cause);
        throw cause;
      }
    });
    saveQueueRef.current = operation;
    await operation;
  }, [report]);

  const scheduleSave = useCallback(
    (patch: NavSavePatch): void => {
      editRevisionRef.current += 1;
      pendingPatchRef.current = { ...pendingPatchRef.current, ...patch };
      if (!mapIdRef.current) return;
      if (saveTimerRef.current !== undefined) window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = window.setTimeout(() => {
        void flushPending().catch(() => undefined);
      }, SAVE_DEBOUNCE_MS);
    },
    [flushPending],
  );

  const saveFacing = useCallback(
    (patch: Partial<NavFacingConfig>): void => {
      if (!map) return;
      const current = map;
      const next: NavFacingConfig = { ...DEFAULT_NAV_FACING, ...current.facing, ...patch };
      setMap({ ...current, facing: next });
      scheduleSave({ facing: next });
    },
    [map, scheduleSave],
  );

  const saveMinimapRoi = useCallback(
    (roi: readonly [number, number, number, number]): void => {
      setMap((current) => (current ? { ...current, minimapRoi: roi } : current));
      scheduleSave({ minimapRoi: roi });
    },
    [scheduleSave],
  );

  const clearMap = useCallback(() => {
    mapIdRef.current = null;
    setMap(null);
    setPreview('');
    setProcessing(DEFAULT_NAV_PROCESSING);
    processingRef.current = DEFAULT_NAV_PROCESSING;
    setWaypoints([]);
    waypointsRef.current = [];
  }, []);

  const selectMap = useCallback(
    async (id: string, options?: { readonly throwOnError?: boolean }): Promise<void> => {
      const selection = ++selectionRevisionRef.current;
      previewRevisionRef.current += 1;
      if (previewTimerRef.current !== undefined) window.clearTimeout(previewTimerRef.current);
      setBusy(true);
      setError('');
      try {
        await flushPending();
        if (selection !== selectionRevisionRef.current) return;
        const loaded = await loadNavMap(id);
        if (selection !== selectionRevisionRef.current) return;
        mapIdRef.current = loaded.map.id;
        setMap(loaded.map);
        setPreview(loaded.preview);
        processingRef.current = loaded.map.processing;
        setProcessing(loaded.map.processing);
        waypointsRef.current = loaded.map.waypoints;
        setWaypoints(loaded.map.waypoints);
        const closed = new Set(closedIdsRef.current);
        closed.delete(id);
        setClosedMapIds(closed);
      } catch (cause) {
        if (selection === selectionRevisionRef.current) report(cause);
        if (options?.throwOnError) throw cause;
      } finally {
        if (selection === selectionRevisionRef.current) setBusy(false);
      }
    },
    [flushPending, report, setClosedMapIds],
  );

  const projectRef = useRef(projectId);
  const projectEpoch = useRef(0);
  // Project identity must invalidate old map selections before a late RPC can commit.
  useLayoutEffect(() => {
    projectRef.current = projectId; projectEpoch.current++; selectionRevisionRef.current++;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    clearMap(); setMaps([]);
    const closed = new Set(loadNavigationTabState(projectId).closed);
    closedIdsRef.current = closed; setClosedIds(closed);
  }, [projectId, clearMap]);
  const refresh = useCallback(
    async (preferId?: string): Promise<void> => {
      const epoch = projectEpoch.current;
      try {
        const listed = await listNavMaps(projectId);
        if (projectRef.current !== projectId || projectEpoch.current !== epoch) return;
        setError('');
        setMaps(listed.maps);
        if (single) {
          const target = preferId ?? preferredMapId;
          if (target && listed.maps.some(item => item.id === target)) await selectMap(target);
          else { clearMap(); if (target) setError('地图不存在'); }
          return;
        }
        const tabs = loadNavigationTabState(projectId);
        const wanted = preferId ?? preferredMapId ?? mapIdRef.current ?? tabs.active;
        const closed = new Set(tabs.closed.filter(id => listed.maps.some(item => item.id === id)));
        // A library is not a tab session: first use opens one document, not every saved map.
        if (!tabs.initialized) {
          const initial = listed.maps.find(item => item.id === wanted)?.id ?? listed.maps[0]?.id;
          listed.maps.forEach(item => { if (item.id !== initial) closed.add(item.id); });
        }
        if (preferId) closed.delete(preferId);
        setClosedMapIds(closed);
        const available = listed.maps.filter(item => !closed.has(item.id));
        const next = available.find((item) => item.id === wanted)?.id ?? available[0]?.id ?? null;
        if (next) await selectMap(next);
        else clearMap();
      } catch (cause) {
        if (projectEpoch.current === epoch) report(cause);
      }
    },
    [clearMap, report, selectMap, setClosedMapIds, projectId, preferredMapId, single],
  );

  useEffect(() => {
    let disposed = false;
    // 放进异步 IIFE：首屏加载期间的 setState 不属于「effect 同步改状态」
    void (async () => {
      await Promise.resolve();
      if (!disposed) await refresh();
    })();
    return () => {
      disposed = true;
      if (saveTimerRef.current !== undefined) window.clearTimeout(saveTimerRef.current);
      if (previewTimerRef.current !== undefined) window.clearTimeout(previewTimerRef.current);
      // 卸载时把没落盘的改动补一次（fire-and-forget；切地图路径会 await flush）。
      const id = mapIdRef.current;
      const patch = pendingPatchRef.current;
      pendingPatchRef.current = {};
      if (id && Object.keys(patch).length > 0) void saveNavMap(id, patch).catch(() => undefined);
    };
  }, [refresh]);

  const removeMap = useCallback(async (): Promise<void> => {
    const current = mapIdRef.current;
    if (!current) return;
    setBusy(true);
    setError('');
    try {
      if (saveTimerRef.current !== undefined) window.clearTimeout(saveTimerRef.current);
      pendingPatchRef.current = {};
      await deleteNavMap(current);
      clearMap();
      const listed = await listNavMaps(projectId);
      setMaps(listed.maps);
      if (listed.maps[0]) await selectMap(listed.maps[0].id);
    } catch (cause) {
      report(cause);
    } finally {
      setBusy(false);
    }
  }, [clearMap, report, selectMap, projectId]);

  const changeProcessing = useCallback(
    (patch: Partial<NavProcessing>): void => {
      const next = { ...processingRef.current, ...patch };
      processingRef.current = next;
      setProcessing(next);
      const id = mapIdRef.current;
      if (!id) return;
      const revision = ++previewRevisionRef.current;
      if (previewTimerRef.current !== undefined) window.clearTimeout(previewTimerRef.current);
      previewTimerRef.current = window.setTimeout(() => {
        if (mapIdRef.current !== id || previewRevisionRef.current !== revision) return;
        void previewNavMap(id, next)
          .then((result) => {
            if (mapIdRef.current === id && previewRevisionRef.current === revision) setPreview(result.preview);
          })
          .catch((cause: unknown) => {
            if (mapIdRef.current === id && previewRevisionRef.current === revision) report(cause);
          });
      }, PREVIEW_DEBOUNCE_MS);
      scheduleSave({ processing: next });
    },
    [report, scheduleSave],
  );

  const commitWaypoints = useCallback(
    (next: readonly NavWaypoint[]): void => {
      waypointsRef.current = next;
      setWaypoints(next);
      scheduleSave({ waypoints: next });
    },
    [scheduleSave],
  );

  const addWaypoint = useCallback(
    (x: number, y: number): void => {
      const current = waypointsRef.current;
      const next: NavWaypoint = {
        id: newWaypointId(),
        name: `路点 ${current.length + 1}`,
        x: Math.round(x),
        y: Math.round(y),
      };
      commitWaypoints([...current, next]);
    },
    [commitWaypoints],
  );

  const moveWaypoint = useCallback(
    (id: string, x: number, y: number): void => {
      commitWaypoints(
        waypointsRef.current.map((item) => (item.id === id ? { ...item, x: Math.round(x), y: Math.round(y) } : item)),
      );
    },
    [commitWaypoints],
  );

  const deleteWaypoint = useCallback(
    (id: string): void => {
      commitWaypoints(waypointsRef.current.filter((item) => item.id !== id));
    },
    [commitWaypoints],
  );

  const renameWaypoint = useCallback(
    (id: string, name: string): void => {
      commitWaypoints(waypointsRef.current.map((item) => (item.id === id ? { ...item, name } : item)));
    },
    [commitWaypoints],
  );

  return {
    flush: flushPending,
    maps,
    closedMapIds,
    setClosedMapIds,
    map,
    preview,
    processing,
    waypoints,
    busy,
    error,
    selectMap,
    closeCurrentMap: async (): Promise<void> => {
      await flushPending();
      selectionRevisionRef.current += 1;
      previewRevisionRef.current += 1;
      clearMap();
    },
    refresh,
    removeMap,
    changeProcessing,
    saveMinimapRoi,
    saveFacing,
    addWaypoint,
    moveWaypoint,
    deleteWaypoint,
    renameWaypoint,
    dismissError,
  };
}
