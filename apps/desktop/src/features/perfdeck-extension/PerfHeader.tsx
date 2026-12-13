import { Download, History, Monitor, Play, RefreshCw, Rocket, Smartphone, Square } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { PerfAppPicker } from './PerfAppPicker';
import { PerfSessionList } from './PerfSessionList';
import type { PerfApp, PerfSession } from './types';

const ICON_BUTTON =
  'flex size-6 shrink-0 items-center justify-center rounded-sm text-dim hover:bg-raised hover:text-fg disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-dim';

/** Run state dot: pulses while collecting, red on failure. */
function StatusDot({ tone }: { tone: 'running' | 'failed' | 'idle' }) {
  return (
    <i
      className={cn(
        'size-1.5 rounded-full',
        tone === 'running' && 'animate-pulse bg-brand',
        tone === 'failed' && 'bg-failed',
        tone === 'idle' && 'bg-faint',
      )}
    />
  );
}

/**
 * Panel header: target + app on the left; run status, export / history / refresh and the
 * round start–stop button on the right (PerfDog-style).
 */
export function PerfHeader({
  targetLabel,
  platform,
  apps,
  appId,
  running,
  phaseLabel,
  tone,
  stage,
  sampleCount,
  elapsed,
  canExport,
  exporting,
  exportTitle,
  canLaunch,
  sessions,
  onApp,
  onLaunch,
  onRefresh,
  onStart,
  onStop,
  onExport,
  onExportSession,
}: {
  targetLabel: string;
  platform: string;
  apps: PerfApp[];
  appId: string;
  running: boolean;
  phaseLabel: string;
  tone: 'running' | 'failed' | 'idle';
  stage: string;
  sampleCount: number;
  elapsed: string;
  canExport: boolean;
  exporting: boolean;
  exportTitle: string;
  canLaunch: boolean;
  sessions: PerfSession[];
  onApp: (id: string) => void;
  onLaunch: () => void;
  onRefresh: () => void;
  onStart: () => void;
  onStop: () => void;
  onExport: () => void;
  onExportSession: (id: string) => void;
}) {
  const isPc = platform === 'windows';
  const [historyOpen, setHistoryOpen] = useState(false);
  const historyRef = useRef<HTMLDivElement>(null);
  const TargetIcon = isPc ? Monitor : Smartphone;

  useEffect(() => {
    if (!historyOpen) return;
    const close = (event: PointerEvent | KeyboardEvent): void => {
      if (event instanceof KeyboardEvent) {
        if (event.key === 'Escape') setHistoryOpen(false);
      } else if (!historyRef.current?.contains(event.target as Node)) {
        setHistoryOpen(false);
      }
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', close);
    };
  }, [historyOpen]);

  const canStart = Boolean(targetLabel) && Boolean(appId);

  return (
    <header className="flex flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-line px-2 py-1.5 text-badge">
      <span
        className="flex h-6 max-w-56 shrink-0 items-center gap-1.5 rounded-sm border border-line bg-panel px-2 text-dim"
        title={targetLabel}
      >
        <TargetIcon className="size-3 shrink-0" />
        <span className="truncate">{targetLabel || '未连接设备'}</span>
      </span>

      {isPc ? (
        <span className="flex h-6 min-w-0 flex-1 items-center truncate rounded-sm border border-line bg-panel px-2 text-fg" title={appId}>
          {appId}
        </span>
      ) : (
        <div className="flex min-w-40 flex-1 items-center gap-1">
          <PerfAppPicker apps={apps} appId={appId} disabled={running} onApp={onApp} />
          {canLaunch ? (
            <button type="button" aria-label="启动应用" title="启动应用" className={ICON_BUTTON} onClick={onLaunch}>
              <Rocket className="size-3.5" />
            </button>
          ) : null}
        </div>
      )}

      <div className="ml-auto flex items-center gap-2">
        <div className="flex items-center gap-1.5 tabular-nums text-dim" aria-label="采集状态">
          <StatusDot tone={tone} />
          <span>{phaseLabel}</span>
          {stage ? <span className="text-faint">{stage}</span> : null}
          {sampleCount > 0 ? <span className="text-faint">{sampleCount}</span> : null}
          <span className="text-faint">{elapsed}</span>
        </div>

        <span className="h-4 w-px bg-line" />

        <button type="button" aria-label="导出" title={exportTitle} className={ICON_BUTTON} disabled={!canExport || exporting} onClick={onExport}>
          <Download className="size-3.5" />
        </button>
        <div ref={historyRef} className="relative">
          <button
            type="button"
            aria-label="历史会话"
            aria-expanded={historyOpen}
            title="历史会话"
            className={cn(ICON_BUTTON, historyOpen && 'bg-raised text-fg')}
            disabled={!sessions.length}
            onClick={() => setHistoryOpen((open) => !open)}
          >
            <History className="size-3.5" />
          </button>
          {historyOpen ? (
            <div className="absolute right-0 top-full z-20 mt-1 w-[26rem] max-w-[90vw] rounded-sm border border-line bg-panel shadow-lg">
              <PerfSessionList
                sessions={sessions}
                busy={exporting}
                onExport={(id) => {
                  setHistoryOpen(false);
                  onExportSession(id);
                }}
              />
            </div>
          ) : null}
        </div>
        <button type="button" aria-label="刷新" title="刷新" className={ICON_BUTTON} disabled={running} onClick={onRefresh}>
          <RefreshCw className="size-3.5" />
        </button>

        <button
          type="button"
          aria-label={running ? '停止' : '开始'}
          title={running ? '停止' : '开始'}
          disabled={running ? false : !canStart}
          onClick={running ? onStop : onStart}
          className={cn(
            'flex size-7 shrink-0 items-center justify-center rounded-full text-bg shadow-sm transition-colors',
            running ? 'bg-failed hover:bg-failed/85' : 'bg-brand hover:bg-brand/85',
            !running && !canStart && 'cursor-not-allowed opacity-40 hover:bg-brand',
          )}
        >
          {running ? <Square className="size-3 fill-current" /> : <Play className="size-3.5 translate-x-px fill-current" />}
        </button>
      </div>
    </header>
  );
}
