export interface PerfDevice {
  id: string;
  platform: string;
  name: string;
  model: string;
  brand: string;
  wifi: boolean;
  /** 组件上报的其他 id（无线 Android 的 adb 序列号）。 */
  aliases?: string[];
}

export interface PerfApp {
  id: string;
  name: string;
  pid?: number;
}

export interface PerfMetric {
  key: string;
  label: string;
  unit: string;
  group: string;
  csvColumn: string;
  chart: string;
  default: boolean;
  /** 聚合项：本身没有样本，开启后按 `<key>:<分组>:<名字>` 展开成多条曲线（各核占用/频率）。 */
  dynamic?: boolean;
}

export interface PerfSample {
  key: string;
  ts: number;
  value: number | null;
}

export interface PerfJob {
  id: string;
  kind: string;
  state: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  stage: string;
  progress: number;
  error?: string;
  result?: {
    sessionId?: string;
    csvPath?: string | null;
    zipPath?: string | null;
    sampleCount?: number;
  };
}

export interface PerfSession {
  id: string;
  deviceId: string;
  caseName: string;
  package: string;
  platform: string;
  mode: string;
  startedAt: number;
  endedAt: number | null;
  status: string;
  sampleCount: number;
}

export interface PerfPoll {
  cursor: number;
  running: boolean;
  state: string;
  samples: PerfSample[];
  screenshots: { ts: number; shotId: string }[];
  error?: string;
}

export interface PerfSeriesPoint {
  key: string;
  ts: number;
  value: number;
}

export interface PerfChartSeries {
  key: string;
  label: string;
  unit?: string;
  points: [number, number][];
}
