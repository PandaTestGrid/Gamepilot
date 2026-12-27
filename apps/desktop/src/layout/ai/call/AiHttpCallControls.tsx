/** HTTP phone controls, styled like the realtime call: pause/mic, waveform, hang up. */
import { AudioLines, Mic, Pause, PhoneOff, Play } from 'lucide-react';
import type { ReactNode } from 'react';

import { LiveWaveform } from '@/components/ui/live-waveform';
import { useToastStore } from '@/stores/toast.store';
import { useHttpAutomationStore } from '@/stores/httpAutomation.store';
import type { LiveVideoPhase } from '@/stores/liveVideo.store';

export function AiHttpCallControls({ phase }: { readonly phase: LiveVideoPhase }): ReactNode {
  const state = useHttpAutomationStore();
  const paused = state.phase === 'paused';
  const listening = state.listening;
  const label = state.phase === 'error' ? '出错' : paused ? '已暂停' : listening ? '正在听…' : '等待指令';
  const toast = (error: unknown): void => {
    useToastStore.getState().push(error instanceof Error ? error.message : String(error));
  };
  return (
    <div
      role="group"
      aria-label="HTTP 电话"
      data-testid="ai-http-call-controls"
      data-phase={phase}
      className="mx-auto grid w-full max-w-[244px] grid-cols-[1fr_auto_1fr] items-center"
    >
      <div className="justify-self-start">
        {!listening && !paused ? (
          <button
            type="button"
            aria-label="开启麦克风"
            title="开启麦克风"
            onClick={() => { void state.start(true).catch(toast); }}
            className="grid size-9 place-items-center rounded-full border border-line bg-raised text-fg hover:bg-active focus-visible:outline-1 focus-visible:outline-brand"
          >
            <Mic className="size-4" />
          </button>
        ) : (
          <button
            type="button"
            aria-label={paused ? '继续操作' : '暂停操作'}
            title={paused ? '继续操作' : '暂停操作'}
            onClick={paused ? state.resume : state.pause}
            className="grid size-9 place-items-center rounded-full border border-line bg-raised text-fg hover:bg-active focus-visible:outline-1 focus-visible:outline-brand"
          >
            {paused ? <Play className="size-4" /> : <Pause className="size-4" />}
          </button>
        )}
      </div>
      <div className="col-start-2 flex flex-col items-center gap-1">
        {listening && !state.analyser ? (
          <AudioLines className="size-6 text-brand" aria-hidden="true" />
        ) : (
          <LiveWaveform
            active={listening && !paused}
            processing={!listening || paused}
            analyser={state.analyser}
            className="w-14 text-brand"
            height={24}
            barWidth={4}
            barGap={3}
            barRadius={2}
            barHeight={4}
            updateRate={32}
            sensitivity={1.6}
            fadeEdges={false}
            aria-label="实时音频波形"
          />
        )}
        <p className="text-body leading-4 text-fg" role="status">{label}</p>
      </div>
      <button
        type="button"
        aria-label="结束电话"
        title="结束电话"
        onClick={() => { void state.stop().catch(toast); }}
        className="grid size-9 place-items-center justify-self-end rounded-full border border-failed/40 bg-failed/10 text-failed hover:bg-failed/20 focus-visible:outline-1 focus-visible:outline-failed"
      >
        <PhoneOff className="size-4" strokeWidth={1.75} />
      </button>
    </div>
  );
}
