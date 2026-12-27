/** 画面栏顶部：保存当前设备截图与录制 MP4 屏幕视频。 */
import { Camera, Circle, Loader2, Square } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';

import { ScreenToolGroup } from '@/features/device/screen/ScreenPaneFrame';
import { isUnknownMethodError, staleEngineHint } from '@/lib/engine/engine-methods';
import { recordingScreenshot, screenRecordStart, screenRecordStatus, screenRecordStop } from '@/lib/rpc';
import { saveImagePath, saveScreenRecordingPath } from '@/lib/window/native-save-dialog';
import { revealPath } from '@/lib/window/native-export';
import { cn } from '@/lib/utils';
import { useEngineStore } from '@/stores/engine.store';
import { useToastStore } from '@/stores/toast.store';

type Busy = 'screenshot' | 'start' | 'stop' | null;

function timestamp(): string {
  const now = new Date();
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

function elapsedLabel(elapsedMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1000));
  return `${Math.floor(totalSeconds / 60)}:${String(totalSeconds % 60).padStart(2, '0')}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function notifyFailure(prefix: string, error: unknown, methods: readonly string[]): void {
  const message = `${prefix}：${errorMessage(error)}`;
  const stale = isUnknownMethodError(message);
  useToastStore.getState().push(
    stale ? staleEngineHint(methods) : message,
    stale
      ? [{ label: '重启引擎', onClick: () => void useEngineStore.getState().restart() }]
      : undefined,
  );
}

function notifySaved(message: string, path: string): void {
  useToastStore.getState().push(
    message,
    [{ label: '打开所在位置', onClick: () => void revealPath(path) }],
    'success',
  );
}

export function ScreenCaptureActions({
  deviceId,
  deviceName,
  connected,
  hasFrame,
  viewportTools,
}: {
  readonly deviceId: string;
  readonly deviceName: string;
  readonly connected: boolean;
  readonly hasFrame: boolean;
  readonly viewportTools: boolean;
}): ReactNode {
  const [busy, setBusy] = useState<Busy>(null);
  const [recording, setRecording] = useState(false);
  const [recordingPath, setRecordingPath] = useState<string | null>(null);
  const [elapsedMs, setElapsedMs] = useState(0);

  useEffect(() => {
    let disposed = false;
    if (!deviceId || !connected) return undefined;
    void screenRecordStatus(deviceId)
      .then((status) => {
        if (disposed) return;
        setRecording(status.active);
        setRecordingPath(status.path);
        setElapsedMs(status.elapsedMs);
        if (!status.active && status.error) {
          useToastStore.getState().push(`录屏失败：${status.error}`);
        }
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
    };
  }, [connected, deviceId]);

  useEffect(() => {
    if (!recording || !deviceId) return undefined;
    let disposed = false;
    const timer = window.setInterval(() => {
      void screenRecordStatus(deviceId)
        .then((status) => {
          if (disposed) return;
          if (status.active) {
            setElapsedMs(status.elapsedMs);
            setRecordingPath(status.path);
            return;
          }
          setRecording(false);
          setElapsedMs(0);
          if (status.error) useToastStore.getState().push(`录屏失败：${status.error}`);
        })
        .catch(() => undefined);
    }, 1000);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [deviceId, recording]);

  const unavailable = !connected || !hasFrame;
  const unavailableHint = !connected
    ? `设备未连接：先连上设备才能${recording ? '操作录屏' : '截图或录制'}（当前 ${deviceName || '无设备'}）`
    : '当前还没有画面，等首帧出来后再试';

  const saveScreenshot = async (): Promise<void> => {
    if (busy || unavailable) return;
    setBusy('screenshot');
    try {
      const picked = await saveImagePath(`screenshot-${timestamp()}`, 'png');
      if (picked.kind === 'cancelled') return;
      if (picked.kind === 'unavailable') {
        useToastStore.getState().push(`保存对话框不可用：${picked.reason}`);
        return;
      }
      const saved = await recordingScreenshot(deviceId, picked.path);
      notifySaved(`截图已保存（${saved.width}×${saved.height}）`, saved.path);
    } catch (error) {
      notifyFailure('截图失败', error, ['recording.screenshot']);
    } finally {
      setBusy(null);
    }
  };

  const stopRecording = async (): Promise<void> => {
    if (busy) return;
    setBusy('stop');
    try {
      const stopped = await screenRecordStop(deviceId);
      setRecording(false);
      setElapsedMs(0);
      setRecordingPath(null);
      if (stopped.error) {
        useToastStore.getState().push(`录屏保存失败：${stopped.error}`);
        return;
      }
      const path = stopped.path ?? recordingPath;
      if (path) notifySaved(`录屏已保存（${elapsedLabel(stopped.durationMs)}）`, path);
    } catch (error) {
      notifyFailure('停止录屏失败', error, ['recording.video.stop']);
    } finally {
      setBusy(null);
    }
  };

  const startRecording = async (): Promise<void> => {
    if (busy || unavailable) return;
    setBusy('start');
    try {
      const picked = await saveScreenRecordingPath(`recording-${timestamp()}`);
      if (picked.kind === 'cancelled') return;
      if (picked.kind === 'unavailable') {
        useToastStore.getState().push(`保存对话框不可用：${picked.reason}`);
        return;
      }
      const started = await screenRecordStart(deviceId, picked.path, 15);
      setRecording(started.active);
      setRecordingPath(started.path ?? picked.path);
      setElapsedMs(started.elapsedMs);
    } catch (error) {
      notifyFailure('开始录制失败', error, ['recording.video.start']);
    } finally {
      setBusy(null);
    }
  };

  const recordTitle = recording
    ? `停止录制并保存${recordingPath ? `到 ${recordingPath}` : ''}`
    : unavailable
      ? unavailableHint
      : `把 ${deviceName || '当前设备'} 画面录制为 MP4`;
  const screenshotTitle = unavailable ? unavailableHint : `把 ${deviceName || '当前设备'} 画面保存为 PNG`;

  return (
    <ScreenToolGroup label="录制与截图" floating={viewportTools}>
      <button
        type="button"
        data-testid="screen-record"
        aria-label={recording ? '停止录制' : '录制'}
        aria-pressed={recording}
        disabled={Boolean(busy) || (!recording && unavailable)}
        title={recordTitle}
        onClick={() => void (recording ? stopRecording() : startRecording())}
        className={cn(
          'flex h-5 shrink-0 items-center gap-1 rounded-sm px-1.5 text-badge whitespace-nowrap text-dim transition-colors hover:bg-raised hover:text-fg focus-visible:outline-1 focus-visible:outline-brand disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-dim',
          recording && 'bg-active text-fg',
        )}
      >
        {busy === 'start' || busy === 'stop' ? (
          <Loader2 className="size-3 animate-spin motion-reduce:animate-none" />
        ) : recording ? (
          <Square className="size-3 fill-current text-failed" />
        ) : (
          <Circle className="size-2.5 fill-failed text-failed" />
        )}
        <span className="tabular-nums">
          {busy === 'start' ? '准备中…' : busy === 'stop' ? '停止中…' : recording ? `停止录制 ${elapsedLabel(elapsedMs)}` : '录制'}
        </span>
      </button>
      <button
        type="button"
        data-testid="screen-screenshot"
        aria-label="截图"
        disabled={Boolean(busy) || unavailable}
        title={unavailable ? unavailableHint : screenshotTitle}
        onClick={() => void saveScreenshot()}
        className="flex h-5 shrink-0 items-center gap-1 rounded-sm px-1.5 text-badge whitespace-nowrap text-dim transition-colors hover:bg-raised hover:text-fg focus-visible:outline-1 focus-visible:outline-brand disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-dim"
      >
        {busy === 'screenshot' ? (
          <Loader2 className="size-3 animate-spin motion-reduce:animate-none" />
        ) : (
          <Camera className="size-3" strokeWidth={1.75} />
        )}
        <span>{busy === 'screenshot' ? '保存中…' : '截图'}</span>
      </button>
    </ScreenToolGroup>
  );
}
