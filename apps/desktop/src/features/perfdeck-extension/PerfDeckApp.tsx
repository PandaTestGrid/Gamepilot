import { useState, type ReactNode } from 'react';
import { Button } from '@/ui/controls';
import { pickDirectoryResult } from '@/lib/window/native-dialog';
import { PerfChartStack } from './PerfChartStack';
import { PerfMetricTree } from './PerfMetricTree';
import { PerfHeader } from './PerfHeader';
import type { PerfSdk } from './perf-client';
import { usePerfRun, type PerfPhase } from './use-perf-run';
import { useScreenTarget } from './use-screen-target';
import { isStaleEngineError } from './perf-client';
import { useEngineStore } from '@/stores/engine.store';

const PHASE: Record<PerfPhase, string> = {
  idle: '就绪',
  preparing: '初始化',
  running: '采集中',
  stopping: '停止中',
  done: '已停止',
  failed: '失败',
};

function duration(seconds: number): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(Math.floor(seconds / 60))}:${pad(seconds % 60)}`;
}

export function PerfDeckApp({ sdk }: { sdk: PerfSdk }): ReactNode {
  const screen = useScreenTarget();
  const pcPackage = screen.window
    ? `${screen.window.process || screen.window.app}(${screen.window.pid})`
    : undefined;
  const targetLabel = screen.device
    ? screen.window
      ? `${screen.window.app} · ${screen.window.title}`
      : `${screen.device.name} · ${screen.device.kind}`
    : '';
  const run = usePerfRun(sdk, {
    deviceId: screen.device?.id,
    name: screen.device?.name,
    connected: screen.device?.status === 'connected' || Boolean(screen.window),
    kind: screen.device?.kind,
    package: pcPackage,
    label: targetLabel,
  });
  const [exporting, setExporting] = useState(false);
  const [notice, setNotice] = useState('');
  const restartEngine = useEngineStore((state) => state.restart);
  const staleEngine = isStaleEngineError(run.error);
  const chosen = run.devices.find((item) => item.id === run.deviceId);
  const shownTarget = targetLabel || (chosen ? `${chosen.name} · ${chosen.platform}` : '');
  const busy = run.phase === 'preparing' || run.phase === 'running' || run.phase === 'stopping';
  const canExport = !busy && Boolean(run.sessionId);

  async function exportSession(sessionId: string): Promise<void> {
    setNotice('');
    const picked = await pickDirectoryResult('选择性能数据导出目录');
    if (picked.kind === 'cancelled') return;
    if (picked.kind === 'unavailable') {
      setNotice(`无法打开目录选择器：${picked.reason}`);
      return;
    }
    setExporting(true);
    try {
      await run.exportTo(picked.path, sessionId);
    } finally {
      setExporting(false);
    }
  }

  const jobStage =
    run.job && !['done', 'failed', 'cancelled'].includes(run.job.state) ? `${run.job.stage} ${run.job.progress}%` : '';
  const tone = run.phase === 'failed' ? 'failed' : busy ? 'running' : 'idle';
  const csvName = run.csvPath.split(/[\\/]/).pop();

  return (
    <main className="flex h-full min-h-0 flex-col bg-canvas text-badge text-fg" aria-label="性能测试">
      <PerfHeader
        targetLabel={shownTarget}
        platform={run.platform}
        apps={run.apps}
        appId={run.appId}
        running={busy}
        phaseLabel={PHASE[run.phase]}
        tone={tone}
        stage={jobStage}
        sampleCount={run.sampleCount}
        elapsed={duration(run.elapsed)}
        canExport={canExport}
        exporting={exporting}
        exportTitle={csvName ? `导出 · ${csvName}` : '导出'}
        canLaunch={run.canLaunch}
        sessions={run.sessions}
        onApp={run.setAppId}
        onLaunch={() => void run.launchApp()}
        onStart={() => void run.start()}
        onStop={() => void run.stop()}
        onRefresh={() => {
          void run.refreshDevices();
          void run.refreshSessions();
        }}
        onExport={() => run.sessionId && void exportSession(run.sessionId)}
        onExportSession={(id) => void exportSession(id)}
      />
      {run.error ? (
        <div role="alert" className="flex items-center gap-1 border-b border-line px-2 py-1 text-failed">
          <span className="min-w-0 break-words">{staleEngine ? '引擎进程还是旧版本：重启引擎后重试' : run.error}</span>
          {staleEngine ? (
            <Button variant="ghost" onClick={() => void restartEngine()}>
              重启引擎
            </Button>
          ) : null}
        </div>
      ) : null}
      {notice ? (
        <div role="status" className="border-b border-line px-2 py-1 text-faint">
          {notice}
        </div>
      ) : null}
      <div className="flex min-h-0 flex-1">
        <PerfMetricTree metrics={run.metrics} selected={run.selected} disabled={busy} onToggle={run.toggleMetric} />
        <PerfChartStack metrics={run.metrics} selected={run.selected} series={run.series} />
      </div>
    </main>
  );
}
