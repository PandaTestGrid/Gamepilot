/** 录制时画面上的半透明小 HUD：实时轨迹 + 当前按住的按键；可拖动。 */
import { type ReactNode, useState } from 'react';

import { DemoTrailMap } from '@/layout/dialogs/DemoTrailMap';
import { useDemoRecorderStore } from '@/stores/demoRecorder.store';
import { useDemoReplayStore } from '@/stores/demoReplay.store';
import { useRecordingHudDrag } from '@/layout/recording/use-recording-hud-drag';
import { useKeyboardMapStore } from '@/stores/keyboardMap.store';

export function RecordingHud(): ReactNode {
  const recording = useDemoRecorderStore((state) => state.running);
  const count = useDemoRecorderStore((state) => state.count);
  const trail = useDemoRecorderStore((state) => state.trail);
  const paused = useDemoRecorderStore((state) => state.paused);
  const reset = useDemoRecorderStore((state) => state.reset);
  const resetting = useDemoRecorderStore((state) => state.resetting);
  const recordingError = useDemoRecorderStore((state) => state.error);
  const stop = useDemoRecorderStore((state) => state.stop);
  const replayDirect = useDemoReplayStore((state) => state.replayDirect);
  const stopReplay = useDemoReplayStore((state) => state.stopReplay);
  const replaying = useDemoReplayStore((state) => state.replaying);
  const replayPaused = useDemoReplayStore((state) => state.paused);
  const pauseReplay = useDemoReplayStore((state) => state.pauseReplay);
  const resumeReplay = useDemoReplayStore((state) => state.resumeReplay);
  const replayError = useDemoReplayStore((state) => state.error);
  const replayTrail = useDemoReplayStore((state) => state.trail);
  const playedSamples = useDemoReplayStore((state) => state.playedSamples);
  const keys = useKeyboardMapStore((state) => state.pressedKeys);
  const vector = useKeyboardMapStore((state) => state.vector);
  const moving = vector.dx !== 0 || vector.dy !== 0;
  const [collapsed, setCollapsed] = useState(false);
  const [keepOpen, setKeepOpen] = useState(false);
  const [stoppedReplay, setStoppedReplay] = useState(false);
  const replayVisible = replaying || replayPaused;
  const showReplayTrail = replayVisible || (!recording && keepOpen && stoppedReplay);
  const stopped = !recording && !replayVisible;
  const activelyRecording = recording && !paused;
  const visible = recording || replayVisible || keepOpen;
  const { root, position, dragHandlers } = useRecordingHudDrag(visible, collapsed);

  if (!visible) return null;

  const stopAll = (): void => {
    stopReplay();
    void stop();
  };
  const stopKeepingOpen = (): void => {
    setKeepOpen(true);
    setStoppedReplay(replayVisible);
    stopAll();
  };
  const close = (): void => {
    setKeepOpen(false);
    setStoppedReplay(false);
    stopAll();
  };
  const resetRecording = (): void => {
    if (!recording) {
      useDemoReplayStore.getState().resetReplay();
      return;
    }
    stopReplay();
    useDemoReplayStore.setState({ trail: [], playedSamples: 0, error: null });
    void reset();
  };
  const toggleReplay = (): void => {
    if (replayPaused) void resumeReplay();
    else if (replaying) pauseReplay();
    else void replayDirect();
  };
  const error = recordingError ?? replayError;

  return (
    <div
      data-testid="recording-hud"
      ref={root}
      {...dragHandlers}
      onMouseDown={(event) => event.stopPropagation()}
      style={position ? { left: position.x, top: position.y } : undefined}
      className={`pointer-events-auto absolute z-20 flex max-h-full max-w-full shrink-0 cursor-move touch-none flex-col gap-1 overflow-auto rounded-sm border border-white/25 bg-black/35 p-1.5 text-[10px] text-white/90 backdrop-blur-[1px] ${
        collapsed ? 'w-[108px]' : 'w-[156px]'
      } ${position ? '' : 'right-0 top-0'}`}
    >
      <div className="flex shrink-0 items-center gap-1 whitespace-nowrap">
        <span
          className={`size-1.5 shrink-0 rounded-full ${stopped || (replaying ? replayPaused : paused) ? 'bg-white/50' : 'animate-pulse bg-red-500'}`}
        />
        <span className="min-w-0 truncate tabular-nums">
          {stopped
            ? '已停止'
            : replayVisible
              ? `回放 ${playedSamples} / ${replayTrail.length}`
              : `录制 ${count}`}
        </span>
        <button
          type="button"
          aria-label={collapsed ? '展开录制面板' : '最小化录制面板'}
          data-testid={collapsed ? 'recording-hud-expand' : 'recording-hud-collapse'}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => setCollapsed(!collapsed)}
          className="pointer-events-auto ml-auto shrink-0 rounded-sm px-1 text-white/70 hover:bg-white/20 hover:text-white"
        >
          {collapsed ? '▢' : '—'}
        </button>
        <button
          type="button"
          aria-label="关闭录制面板"
          data-testid="recording-hud-close"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={close}
          className="pointer-events-auto shrink-0 rounded-sm px-1 text-white/70 hover:bg-white/20 hover:text-white"
        >
          ✕
        </button>
      </div>
      {collapsed ? null : (
        <>
          <div className="flex shrink-0 items-center gap-1 whitespace-nowrap">
            <button
              type="button"
              data-testid="recording-hud-reset"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={resetRecording}
              disabled={resetting || activelyRecording}
              className="pointer-events-auto rounded-sm bg-white/20 px-1.5 py-0.5 hover:bg-white/30 disabled:opacity-50"
            >
              {resetting ? '重置中' : '重置'}
            </button>
            <button
              type="button"
              data-testid="recording-hud-review"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={toggleReplay}
              disabled={resetting || activelyRecording}
              className="pointer-events-auto rounded-sm bg-white/20 px-1.5 py-0.5 hover:bg-white/30 disabled:opacity-50"
            >
              {replaying && !replayPaused ? '暂停' : '回放'}
            </button>
            <button
              type="button"
              data-testid="recording-hud-stop"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={stopKeepingOpen}
              disabled={stopped}
              className="pointer-events-auto rounded-sm bg-white/20 px-1.5 py-0.5 hover:bg-white/30 disabled:opacity-50"
            >
              停止
            </button>
          </div>
          {error ? (
            <div role="alert" className="max-w-[132px] text-red-300">
              {error}
            </div>
          ) : null}
          <DemoTrailMap
            vectors={showReplayTrail ? replayTrail : trail}
            playedSamples={showReplayTrail ? playedSamples : undefined}
            width={132}
            height={84}
          />
          <div className="flex max-w-[132px] flex-wrap gap-0.5">
            {keys.length === 0 && !moving ? <span className="text-white/50">无按键</span> : null}
            {moving ? <span className="rounded-sm bg-white/20 px-1">摇杆</span> : null}
            {keys.map((key) => (
              <span key={key} className="rounded-sm bg-white/20 px-1">
                {key}
              </span>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
