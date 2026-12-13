import { useCallback, useEffect, useRef, useState } from 'react';
import { messageOf } from '@/lib/errors';
import { startAndroidApp } from '@/lib/rpc/android';
import { listDeviceApps } from '@/lib/rpc/device-apps';
import * as api from './perf-client';
import { matchPerfDevice } from './target-match';
import type { PerfSdk } from './perf-client';
import type {
  PerfApp,
  PerfChartSeries,
  PerfDevice,
  PerfJob,
  PerfMetric,
  PerfSample,
  PerfSession,
} from './types';

export type PerfPhase = 'idle' | 'preparing' | 'running' | 'stopping' | 'done' | 'failed';

const TERMINAL = new Set(['done', 'failed', 'cancelled']);
/** 每序列最多保留的原始点（30k ≈ 5 次/秒的 100 分钟）；再长才滚掉最旧的。 */
const MAX_SERIES_POINTS = 30_000;

export interface PerfTarget {
  readonly deviceId?: string;
  readonly name?: string;
  /** 画面里这台设备是否已连接；没连上时不去读应用列表（否则会退回包名列表）。 */
  readonly connected?: boolean;
  readonly kind?: string;
  readonly package?: string;
  readonly label?: string;
}

export function usePerfRun(sdk: PerfSdk, target?: PerfTarget) {
  const targetId = target?.deviceId;
  const targetName = target?.name;
  const targetConnected = target?.connected !== false;
  const targetKind = target?.kind;
  const targetPackage = target?.package;
  const targetLabel = target?.label;
  const [devices, setDevices] = useState<PerfDevice[]>([]);
  const [deviceId, setDeviceId] = useState('');
  const platform = devices.find((device) => device.id === deviceId)?.platform ?? 'android';
  const [mode, setModeState] = useState('usb');
  const [apps, setApps] = useState<PerfApp[]>([]);
  const [appId, setAppId] = useState('');
  const [metrics, setMetrics] = useState<PerfMetric[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [phase, setPhase] = useState<PerfPhase>('idle');
  const [job, setJob] = useState<PerfJob | null>(null);
  const [sessionId, setSessionId] = useState('');
  const [series, setSeries] = useState<Record<string, PerfChartSeries>>({});
  const [sampleCount, setSampleCount] = useState(0);
  const [error, setError] = useState('');
  const [csvPath, setCsvPath] = useState('');
  const [sessions, setSessions] = useState<PerfSession[]>([]);
  const [elapsed, setElapsed] = useState(0);

  const jobRef = useRef<PerfJob | null>(null);
  const baseTs = useRef(0);
  const cursor = useRef(0);
  const busy = useRef(false);
  const lastDevice = useRef('');
  const deviceIdRef = useRef('');

  const applyJob = useCallback((next: PerfJob | null) => {
    jobRef.current = next;
    setJob(next);
  }, []);

  const refreshDevices = useCallback(async () => {
    try {
      const list = await api.readDevices(sdk);
      setDevices(list);
      const current = deviceIdRef.current;
      const wanted = targetKind === 'windows'
        ? list.find((item) => item.platform === 'windows')
        : targetId
          ? matchPerfDevice(list, targetId, targetName)
          : undefined;
      if (targetId && !wanted && targetKind !== 'windows') {
        setError('性能组件里没有找到画面当前这台设备：确认设备已连接，再点刷新');
        setDeviceId('');
        deviceIdRef.current = '';
        return;
      }
      if (targetKind === 'windows' && !wanted) {
        setError('PC 性能采集仅支持 Windows 宿主');
        setDeviceId('');
        deviceIdRef.current = '';
        return;
      }
      const chosen = wanted?.id ?? (current && list.some((item) => item.id === current) ? current : (list[0]?.id ?? ''));
      deviceIdRef.current = chosen;
      setDeviceId(chosen);
      // 同一台手机 USB/无线各一条、id 相同：模式要按匹配到的那条（wanted）取，不能再按 id 找第一条。
      const device = wanted ?? list.find((item) => item.id === chosen);
      if (device) setModeState(device.wifi ? 'wifi' : 'usb');
    } catch (cause) {
      setError(messageOf(cause));
    }
  }, [sdk, targetId, targetKind, targetName]);

  const refreshSessions = useCallback(async () => {
    try {
      setSessions(await api.listSessions(sdk));
    } catch {
      /* 历史列表失败不影响采集 */
    }
  }, [sdk]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void refreshDevices();
      void refreshSessions();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [refreshDevices, refreshSessions]);

  // 设备变化：拉应用列表（同一设备刷新不覆盖用户选的应用）。
  useEffect(() => {
    if (!deviceId) return;
    const changed = lastDevice.current !== deviceId;
    lastDevice.current = deviceId;
    if (!changed && apps.length) return;
    if (targetPackage) return;
    let active = true;
    // 应用列表必须和画面完全一致：用画面设备 id 读 device.apps（带应用名）。
    // 画面没连设备时不要退回到组件的「只有包名」列表 —— 两处对不上就是这个原因。
    if (targetId && !targetConnected) return;
    const fallback = (): Promise<PerfApp[]> =>
      platform === 'windows' ? api.readProcesses(sdk, deviceId) : api.readApps(sdk, deviceId, platform);
    const request = targetId
      ? listDeviceApps(targetId)
          .then((result) =>
            result.apps.map((app) => ({ id: app.packageName, name: app.name ?? '' })),
          )
          .catch((cause: unknown) => {
            // 读不到画面那套应用时宁可留空，也不要把「只有包名」的旧列表留在界面上。
            setApps([]);
            throw cause;
          })
      : fallback();
    void request
      .then((list) => {
        if (!active) return;
        setApps(list);
        if (changed) setAppId('');
      })
      .catch((cause: unknown) => {
        if (active) setError(messageOf(cause));
      });
    return () => {
      active = false;
    };
  }, [deviceId, platform, targetConnected, targetId, targetPackage, apps.length, sdk]);

  // 模式变化：指标集合与默认勾选跟着换。
  useEffect(() => {
    let active = true;
    void api
      .readMetrics(sdk, platform, mode)
      .then((list) => {
        if (!active) return;
        setMetrics(list);
        setSelected(list.filter((item) => item.default && item.chart === 'series').map((item) => item.key));
      })
      .catch((cause: unknown) => {
        if (active) setError(messageOf(cause));
      });
    return () => {
      active = false;
    };
  }, [mode, platform, sdk]);

  const appendSamples = useCallback((samples: PerfSample[]) => {
    if (!baseTs.current) baseTs.current = samples[0]?.ts ?? 0;
    const base = baseTs.current;
    setSeries((previous) => {
      const next = { ...previous };
      for (const sample of samples) {
        if (sample.value === null || !Number.isFinite(sample.value)) continue;
        const x = Math.round(((sample.ts - base) / 1e8)) / 10;
        const item = next[sample.key] ?? { key: sample.key, label: sample.key, points: [] };
        // 原始样本尽量都留着：图表渲染时按像素抽稀，不能在这里把左侧历史直接丢掉。
        const points = item.points.length >= MAX_SERIES_POINTS ? item.points.slice(-(MAX_SERIES_POINTS - 1)) : item.points.slice();
        points.push([x, sample.value]);
        next[sample.key] = { ...item, points };
      }
      return next;
    });
  }, []);

  const effectiveAppId = targetPackage || appId;
  // 只有画面连着的 Android 设备能由宿主拉起应用（iOS/PC 没有这条通道）。
  const launchId = platform === 'android' && targetId && /^(android|emulator):/i.test(targetId) ? targetId : '';
  const canLaunch = Boolean(launchId && effectiveAppId);

  const launchApp = useCallback(async () => {
    if (!launchId || !effectiveAppId) return;
    try {
      await startAndroidApp(launchId, effectiveAppId);
    } catch (cause) {
      setError(`启动应用失败：${messageOf(cause)}`);
    }
  }, [launchId, effectiveAppId]);

  const start = useCallback(async () => {
    if (!deviceId) {
      setError('画面还没有连接设备');
      return;
    }
    if (!effectiveAppId) {
      setError('先选择应用');
      return;
    }
    if (!selected.length) {
      setError('至少勾选一个指标');
      return;
    }
    setError('');
    setSeries({});
    setCsvPath('');
    setSampleCount(0);
    setElapsed(0);
    baseTs.current = 0;
    cursor.current = 0;
    setPhase('preparing');
    try {
      // 先把应用拉起来再采集：应用已经在前台时只是回到前台，不会重启；拉起失败不拦采集。
      if (launchId) await startAndroidApp(launchId, effectiveAppId).catch(() => undefined);
      const result = await api.startSession(sdk, { deviceId, platform, package: effectiveAppId, mode, metrics: selected });
      setSessionId(result.sessionId);
      applyJob({ id: result.jobId, kind: 'start', state: 'queued', stage: '排队', progress: 0 });
    } catch (cause) {
      setError(messageOf(cause));
      setPhase('failed');
    }
  }, [applyJob, deviceId, effectiveAppId, launchId, mode, platform, selected, sdk]);

  const stop = useCallback(async () => {
    if (!sessionId) return;
    setPhase('stopping');
    try {
      const result = await api.stopSession(sdk, sessionId);
      if (result.jobId) applyJob({ id: result.jobId, kind: 'stop', state: 'queued', stage: '排队', progress: 0 });
    } catch (cause) {
      setError(messageOf(cause));
      setPhase('failed');
    }
  }, [applyJob, sessionId, sdk]);

  // 单条轮询：job 状态 + 样本增量；同一时刻只允许一个在途请求。
  useEffect(() => {
    if (phase !== 'preparing' && phase !== 'running' && phase !== 'stopping') return;
    let active = true;
    const tick = async () => {
      if (busy.current || !active) return;
      busy.current = true;
      try {
        const current = jobRef.current;
        if (current && !TERMINAL.has(current.state)) {
          const next = await api.readJob(sdk, current.id);
          if (!active) return;
          applyJob(next);
          if (next.state === 'failed') {
            setError(next.error ?? '采集任务失败');
            setPhase('failed');
            return;
          }
          if (next.state === 'done') {
            if (next.kind === 'stop') {
              setPhase('done');
              setCsvPath(next.result?.csvPath ?? '');
              if (typeof next.result?.sampleCount === 'number') setSampleCount(next.result.sampleCount);
              void refreshSessions();
            } else {
              setPhase('running');
            }
            return;
          }
        }
        if (phase === 'running' && sessionId) {
          const batch = await api.pollSamples(sdk, sessionId, cursor.current);
          if (!active) return;
          cursor.current = batch.cursor;
          setSampleCount(batch.cursor);
          if (batch.samples.length) appendSamples(batch.samples);
          if (batch.error) {
            setError(batch.error);
            setPhase('failed');
          } else if (!batch.running) {
            if (batch.state === 'failed') {
              setError(batch.error ?? '采集已终止');
              setPhase('failed');
            } else {
              setPhase('done');
            }
          }
        }
      } catch (cause) {
        if (active) {
          setError(messageOf(cause));
          setPhase('failed');
        }
      } finally {
        busy.current = false;
      }
    };
    const timer = window.setInterval(() => void tick(), 1000);
    void tick();
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [appendSamples, applyJob, phase, refreshSessions, sdk, sessionId]);

  useEffect(() => {
    if (phase !== 'running') return;
    const startedAt = Date.now();
    const timer = window.setInterval(() => setElapsed(Math.floor((Date.now() - startedAt) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [phase]);

  const chooseDevice = useCallback(
    (id: string) => {
      deviceIdRef.current = id;
      setDeviceId(id);
      const device = devices.find((item) => item.id === id);
      if (device) setModeState(device.wifi ? 'wifi' : 'usb');
    },
    [devices],
  );

  const toggleMetric = useCallback((key: string) => {
    setSelected((previous) => (previous.includes(key) ? previous.filter((item) => item !== key) : [...previous, key]));
  }, []);

  const exportTo = useCallback(
    async (dir: string, id = sessionId) => {
      if (!id) return;
      try {
        const result = await api.exportSession(sdk, id, dir);
        setCsvPath(result.csvPath ?? result.csvDir ?? dir);
      } catch (cause) {
        setError(messageOf(cause));
      }
    },
    [sdk, sessionId],
  );

  return {
    devices,
    deviceId,
    platform,
    setDeviceId: chooseDevice,
    mode,
    canLaunch,
    launchApp,
    setMode: setModeState,
    apps: targetPackage
      ? [{ id: targetPackage, name: targetLabel ?? '' }]
      : targetId && !targetConnected
        ? []
        : apps,
    appId: effectiveAppId,
    setAppId,
    metrics,
    selected,
    toggleMetric,
    phase,
    job,
    sessionId,
    series,
    sampleCount,
    elapsed,
    error,
    csvPath,
    sessions,
    refreshDevices,
    refreshSessions,
    start,
    stop,
    exportTo,
  };
}
