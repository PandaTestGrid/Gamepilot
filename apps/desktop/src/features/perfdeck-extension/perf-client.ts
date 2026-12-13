import type {
  PerfApp,
  PerfDevice,
  PerfJob,
  PerfMetric,
  PerfPoll,
  PerfSample,
  PerfSession,
} from './types';

/** Structural subset of the host SDK; keeps this feature independent of the extensions host. */
export interface PerfSdk {
  invoke(method: string, params?: Record<string, unknown>): Promise<unknown>;
}

function record(value: unknown, what: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${what}响应格式错误`);
  return value as Record<string, unknown>;
}

function list(value: unknown, what: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${what}响应格式错误`);
  return value;
}

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/** 旧引擎进程不认识新参数/方法时，前端给出可操作提示，而不是裸英文/堆栈。 */
export function isStaleEngineError(message: string): boolean {
  return (
    message.includes('不支持的参数: platform') ||
    message.includes('扩展未提供此宿主方法') ||
    message.includes('Unknown method') ||
    message.includes('未知方法: perf.')
  );
}

export async function readDevices(sdk: PerfSdk): Promise<PerfDevice[]> {
  const data = record(await sdk.invoke('perf.devices', {}), '设备');
  return list(data.devices, '设备').map((item) => {
    const device = record(item, '设备');
    if (!text(device.id)) throw new Error('设备响应缺少 id');
    return {
      id: text(device.id),
      platform: text(device.platform, 'android'),
      name: text(device.name) || text(device.model) || text(device.id),
      model: text(device.model),
      brand: text(device.brand),
      wifi: device.wifi === true,
      aliases: Array.isArray(device.aliases) ? device.aliases.filter((alias): alias is string => typeof alias === 'string') : [],
    };
  });
}

export async function readApps(sdk: PerfSdk, deviceId: string, platform: string): Promise<PerfApp[]> {
  const data = record(await sdk.invoke('perf.apps', { deviceId, platform }), '应用列表');
  return list(data.apps, '应用列表').map((item) => {
    const app = record(item, '应用');
    return { id: text(app.id), name: text(app.name) };
  });
}

export async function readProcesses(sdk: PerfSdk, deviceId: string): Promise<PerfApp[]> {
  const data = record(await sdk.invoke('perf.processes', { deviceId }), '进程列表');
  return list(data.processes, '进程列表').map((item) => {
    const process = record(item, '进程');
    const pid = typeof process.pid === 'number' ? process.pid : 0;
    return { id: text(process.id), name: text(process.name) || text(process.id), pid };
  });
}

export async function readMetrics(sdk: PerfSdk, platform: string, mode: string): Promise<PerfMetric[]> {
  const data = record(await sdk.invoke('perf.metrics', { platform, mode }), '指标');
  return list(data.metrics, '指标').map((item) => {
    const metric = record(item, '指标');
    return {
      key: text(metric.key),
      label: text(metric.label),
      unit: text(metric.unit),
      group: text(metric.group) || text(metric.key),
      csvColumn: text(metric.csvColumn),
      chart: text(metric.chart, 'series'),
      default: metric.default === true,
      dynamic: metric.dynamic === true,
    };
  });
}

export async function startSession(
  sdk: PerfSdk,
  input: { deviceId: string; platform: string; package: string; mode: string; metrics: string[]; name?: string },
): Promise<{ jobId: string; sessionId: string }> {
  const data = record(await sdk.invoke('perf.start', input), '开始采集');
  const jobId = text(data.jobId);
  const sessionId = text(data.sessionId);
  if (!jobId || !sessionId) throw new Error('开始采集响应缺少 jobId/sessionId');
  return { jobId, sessionId };
}

type JobState = PerfJob['state'];

function toState(value: string): JobState {
  switch (value) {
    case 'queued':
    case 'running':
    case 'done':
    case 'failed':
    case 'cancelled':
      return value;
    default:
      throw new Error('任务状态未知');
  }
}

function toResult(value: unknown): PerfJob['result'] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const item = record(value, '任务结果');
  return {
    sessionId: typeof item.sessionId === 'string' ? item.sessionId : undefined,
    csvPath: typeof item.csvPath === 'string' ? item.csvPath : null,
    zipPath: typeof item.zipPath === 'string' ? item.zipPath : null,
    sampleCount: count(item.sampleCount),
  };
}

function toJob(value: unknown): PerfJob {
  const job = record(value, '任务');
  return {
    id: text(job.id),
    kind: text(job.kind),
    state: toState(text(job.state, 'failed')),
    stage: text(job.stage),
    progress: count(job.progress),
    error: typeof job.error === 'string' ? job.error : undefined,
    result: toResult(job.result),
  };
}

export async function readJob(sdk: PerfSdk, jobId: string): Promise<PerfJob> {
  return toJob(await sdk.invoke('perf.job', { jobId }));
}

export async function pollSamples(sdk: PerfSdk, sessionId: string, cursor: number): Promise<PerfPoll> {
  const data = record(await sdk.invoke('perf.poll', { sessionId, cursor }), '采集数据');
  const samples: PerfSample[] = list(data.samples, '采集数据').map((item) => {
    const sample = record(item, '样本');
    return {
      key: text(sample.key),
      ts: count(sample.ts),
      value: typeof sample.value === 'number' && Number.isFinite(sample.value) ? sample.value : null,
    };
  });
  const screenshots = Array.isArray(data.screenshots)
    ? data.screenshots.flatMap((item) => {
        const shot = record(item, '截图');
        return typeof shot.ts === 'number' ? [{ ts: shot.ts, shotId: text(shot.shotId) }] : [];
      })
    : [];
  return {
    cursor: count(data.cursor),
    running: data.running === true,
    state: text(data.state),
    samples,
    screenshots,
    error: typeof data.error === 'string' ? data.error : undefined,
  };
}

export async function stopSession(sdk: PerfSdk, sessionId: string): Promise<{ jobId?: string }> {
  const data = record(await sdk.invoke('perf.stop', { sessionId }), '停止采集');
  const jobId = text(data.jobId);
  return jobId ? { jobId } : {};
}

export async function cancelJob(sdk: PerfSdk, jobId: string): Promise<void> {
  await sdk.invoke('perf.cancel', { jobId });
}

export async function listSessions(sdk: PerfSdk): Promise<PerfSession[]> {
  const data = record(await sdk.invoke('perf.sessions', {}), '历史会话');
  return list(data.sessions, '历史会话').map((item) => {
    const session = record(item, '会话');
    return {
      id: text(session.id),
      deviceId: text(session.deviceId),
      caseName: text(session.caseName),
      package: text(session.package),
      platform: text(session.platform),
      mode: text(session.mode),
      startedAt: count(session.startedAt),
      endedAt: typeof session.endedAt === 'number' ? session.endedAt : null,
      status: text(session.status),
      sampleCount: count(session.sampleCount),
    };
  });
}

export async function exportSession(
  sdk: PerfSdk,
  sessionId: string,
  dir: string,
): Promise<{ csvPath?: string; zipPath?: string; csvDir?: string }> {
  const data = record(await sdk.invoke('perf.export', { sessionId, dir }), '导出');
  return {
    csvPath: typeof data.csvPath === 'string' ? data.csvPath : undefined,
    zipPath: typeof data.zipPath === 'string' ? data.zipPath : undefined,
    csvDir: typeof data.csvDir === 'string' ? data.csvDir : undefined,
  };
}
