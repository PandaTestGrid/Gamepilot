/** Call controls. Device operations never become part of the voice status. */
import { AudioLines, PhoneOff, Square } from 'lucide-react';
import type { ReactNode } from 'react';

import { LiveWaveform } from '@/components/ui/live-waveform';
import type { LiveVideoPhase } from '@/stores/liveVideo.store';

const LABELS: Readonly<Record<LiveVideoPhase, string>> = {
  idle: '语音助手',
  connecting: '连接中…',
  queued: '排队中…',
  listening: '正在听…',
  speaking: 'AI 说话中…',
  // Device tasks run in parallel with the microphone.
  acting: '正在听…',
  error: '连接失败',
};

export function AiLiveVoiceConversation({
  phase,
  analyser,
  hasTask = false,
  textOnly = false,
  onInterrupt,
  onStop,
}: {
  readonly phase: LiveVideoPhase;
  readonly analyser: AnalyserNode | null;
  readonly hasTask?: boolean;
  readonly textOnly?: boolean;
  readonly onInterrupt: () => void;
  readonly onStop: () => void;
}): ReactNode {
  const listening = phase === 'listening' || phase === 'acting';
  const acting = phase === 'acting' || hasTask;
  const interruptLabel = acting ? '停止当前任务' : '打断 AI 说话';

  return (
    <div
      role="group"
      aria-label="音视频双工"
      data-testid="ai-live-voice-conversation"
      data-phase={phase}
      className="mx-auto grid w-full max-w-[244px] grid-cols-[1fr_auto_1fr] items-center"
    >
      {phase === 'speaking' || acting ? (
        <button
          type="button"
          aria-label={interruptLabel}
          title={interruptLabel}
          onClick={onInterrupt}
          className="grid size-9 place-items-center rounded-full border border-line bg-raised text-fg hover:bg-active focus-visible:outline-1 focus-visible:outline-brand"
        >
          {acting ? <Square className="size-3.5 fill-current" /> : <AudioLines className="size-4" />}
        </button>
      ) : null}
      <div className="col-start-2 flex flex-col items-center gap-1">
        {listening && !analyser ? (
          <AudioLines className="size-6 text-brand" aria-hidden="true" />
        ) : (
          <LiveWaveform
            active={listening}
            processing={!listening}
            analyser={analyser}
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
        <p className="text-body leading-4 text-fg" role="status">{listening && textOnly ? '文字指令' : LABELS[phase]}</p>
      </div>
      <button
        type="button"
        aria-label="结束音视频双工"
        title="结束音视频双工"
        onClick={onStop}
        className="grid size-9 place-items-center justify-self-end rounded-full border border-failed/40 bg-failed/10 text-failed hover:bg-failed/20 focus-visible:outline-1 focus-visible:outline-failed"
      >
        <PhoneOff className="size-4" strokeWidth={1.75} />
      </button>
    </div>
  );
}
