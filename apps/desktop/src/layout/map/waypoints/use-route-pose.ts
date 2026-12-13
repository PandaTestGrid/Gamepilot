/** Ephemeral planning/localization results, isolated by their complete input context. */
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { messageOf } from '@/lib/errors';
import { type NavCell, type NavPose, type NavWaypoint, locateNavPose, planNavRoute } from '@/lib/rpc';
import type { NormRect } from '@/types';

export interface RoutePoseState {
  readonly maskRevision?: number;
  readonly route: readonly NavCell[];
  readonly pose: NavPose | null;
  readonly busy: boolean;
  readonly error: string;
  readonly plan: () => Promise<void>;
  readonly locate: () => Promise<void>;
  readonly clear: () => void;
}

interface RoutePoseOptions {
  readonly mapId: string | null;
  readonly waypoints: readonly NavWaypoint[];
  /** Pass null on disconnect, even when a device remains selected. */
  readonly deviceId: string | null;
  readonly margin?: number;
  readonly gridSize?: number;
  readonly processingKey?: string;
  readonly roi?: NormRect | null;
}
interface ResultState {
  readonly key: symbol;
  readonly maskRevision?: number;
  readonly route: readonly NavCell[];
  readonly pose: NavPose | null;
  readonly planning: boolean;
  readonly locating: boolean;
  readonly error: string;
}
const emptyState = (key: symbol): ResultState => ({ key, route: [], pose: null, planning: false, locating: false, error: '' });

export function useRoutePose({ mapId, waypoints, deviceId, processingKey = '', roi = null, margin = 0, gridSize = 1 }: RoutePoseOptions): RoutePoseState {
  const signature = JSON.stringify([mapId, deviceId, waypoints, processingKey, roi, margin, gridSize]);
  // Each committed visit gets a unique identity, including A → B → A.
  const key = useMemo(() => Symbol(signature), [signature]);
  const [state, setState] = useState<ResultState>(() => emptyState(key));
  const context = useRef({ key, generation: 0 });
  const requests = useRef({ plan: 0, locate: 0, latest: 0 });
  const mounted = useRef(false);
  // Invalidate before any asynchronous completion can commit after a context switch.
  // State is also key-gated during render, so no old frame is exposed before effects.
  useLayoutEffect(() => {
    mounted.current = true;
    if (context.current.key !== key) context.current = { key, generation: context.current.generation + 1 };
    return () => { mounted.current = false; context.current.generation += 1; };
  }, [key]);

  const clear = useCallback(() => {
    context.current.generation += 1;
    setState(emptyState(context.current.key));
  }, []);

  const run = useCallback(async (kind: 'plan' | 'locate'): Promise<void> => {
    if (!mapId || context.current.key !== key || !mounted.current) return;
    const generation = context.current.generation;
    const request = ++requests.current.latest;
    requests.current[kind] = request;
    const valid = (): boolean => mounted.current && context.current.key === key &&
      context.current.generation === generation && requests.current[kind] === request;
    const update = (patch: Partial<ResultState>): void => {
      setState((previous) => ({ ...(previous.key === key ? previous : emptyState(key)), ...patch }));
    };
    const flag = kind === 'plan' ? 'planning' : 'locating';
    update({ [flag]: true, error: '', ...(kind === 'plan' ? { route: [] } : { pose: null }) });
    try {
      if (kind === 'plan') {
        const result = await planNavRoute(mapId, waypoints.map(({ x, y }) => ({ x, y })), undefined, { margin, gridSize });
        if (valid()) update({ route: result.route, maskRevision: result.maskRevision });
      } else {
        if (!deviceId) throw new Error('没有已连接的设备');
        const result = await locateNavPose(mapId, { deviceId, ...(roi ? { roi } : {}) });
        // Keep found:false as an explicit current observation, not a stale success.
        if (valid()) update({ pose: result });
      }
    } catch (cause) {
      if (valid() && requests.current.latest === request) update({ error: messageOf(cause) });
    } finally {
      if (valid()) update({ [flag]: false });
    }
  }, [deviceId, key, mapId, roi, waypoints, margin, gridSize]);

  const plan = useCallback(() => run('plan'), [run]);
  const locate = useCallback(() => run('locate'), [run]);
  const shown = state.key === key ? state : emptyState(key);
  return { maskRevision: shown.maskRevision, route: shown.route, pose: shown.pose, busy: shown.planning || shown.locating, error: shown.error, plan, locate, clear };
}
