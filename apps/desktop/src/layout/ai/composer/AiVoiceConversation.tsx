/** Separate microphone and phone entries, plus the compact voice-conversation strip. */
import { Loader2, Mic, Phone, Square } from 'lucide-react';
import type { ReactNode } from 'react';

import { useDualBrainStore } from '@/stores/dualBrain.store';
import { useVoiceModelStore } from '@/stores/voiceModel.store';

import { LiveWaveform } from '@/components/ui/live-waveform';
import { cn } from '@/lib/utils';

export interface AiVoiceConversationProps {
  readonly recording: boolean;
  readonly transcribing: boolean;
  readonly continuous: boolean;
  readonly busy: boolean;
  readonly analyser: AnalyserNode | null;
  readonly onStartConversation: () => void;
  readonly onStartDuplex: () => void;
  readonly onFinishListening: () => void;
  readonly onStopConversation: () => void;
}

type VoicePhase = 'listening' | 'transcribing' | 'replying' | 'waiting';

// Between the project's foreground and dim tokens: readable on dark panels without competing with the cyan state accent.
const WAVEFORM_COLOR = '#c5cad3';

function phaseOf({
  recording,
  transcribing,
  continuous,
  busy,
}: Pick<AiVoiceConversationProps, 'recording' | 'transcribing' | 'continuous' | 'busy'>): VoicePhase | null {
  if (recording) return 'listening';
  if (transcribing) return 'transcribing';
  if (continuous && busy) return 'replying';
  if (continuous) return 'waiting';
  return null;
}

const PHASE_LABEL: Readonly<Record<VoicePhase, string>> = {
  listening: '正在听…',
  transcribing: '识别中…',
  replying: 'AI 回复中…',
  waiting: '等待说话',
};

export function AiVoiceConversation({
  recording,
  transcribing,
  continuous,
  busy,
  analyser,
  onStartConversation,
  onStartDuplex,
  onFinishListening,
  onStopConversation,
}: AiVoiceConversationProps): ReactNode {
  const phase = phaseOf({ recording, transcribing, continuous, busy });
  const httpProtocol = useVoiceModelStore((state) => state.protocol === 'http');
  const fastSlow = useDualBrainStore((state) => state.enabled);
  if (phase === null) {
    return (
      <div className="flex shrink-0 items-center gap-1" data-testid="ai-voice-entry">
        <button
          type="button"
          data-testid="ai-voice-toggle"
          aria-label="开始语音对话"
          title="开始语音对话"
          onClick={onStartConversation}
          className="flex size-6 shrink-0 items-center justify-center rounded-full border border-line text-dim hover:bg-raised hover:text-fg"
        >
          <Mic className="size-3.5" />
        </button>
        {!httpProtocol || fastSlow ? (
          <button
            type="button"
            data-testid="ai-live-call-start"
            aria-label={httpProtocol ? '开始单工自动化' : '开始音视频双工'}
            title={httpProtocol ? '开始单工自动化' : '开始音视频双工'}
            onClick={onStartDuplex}
            className="flex size-6 shrink-0 items-center justify-center rounded-full border border-line text-dim hover:bg-raised hover:text-fg"
          >
            <Phone className="size-3.5" />
          </button>
        ) : null}
      </div>
    );
  }

  const listening = phase === 'listening';
  return (
    <div
      role="group"
      aria-label="语音对话"
      data-testid="ai-voice-conversation"
      data-phase={phase}
      className="flex min-h-7 min-w-0 flex-1 items-center gap-2 px-0.5"
    >
      {listening ? (
        <button
          type="button"
          data-testid="ai-voice-finish"
          aria-label="结束收音并识别"
          title="结束收音并识别"
          onClick={onFinishListening}
          className="relative flex size-6 shrink-0 items-center justify-center rounded-full border border-brand/60 bg-raised text-brand hover:bg-active"
        >
          <Mic className="size-3.5 animate-pulse" />
        </button>
      ) : (
        <div className="relative flex size-6 shrink-0 items-center justify-center rounded-full border border-line bg-raised text-dim">
          {transcribing ? <Loader2 className="size-3.5 animate-spin" /> : <Mic className="size-3.5" />}
        </div>
      )}
      <div className={cn('min-w-0 flex-1', listening ? 'text-brand' : 'text-dim')}>
        <p className="mb-0.5 text-[10px] leading-none text-current" role="status" aria-live="polite">
          {PHASE_LABEL[phase]}
        </p>
        <LiveWaveform
          active={listening}
          processing={!listening}
          analyser={analyser}
          height={16}
          barWidth={2}
          barGap={2}
          barRadius={1}
          barHeight={2}
          historySize={48}
          updateRate={32}
          sensitivity={1.6}
          mode="static"
          fadeEdges={false}
          barColor={WAVEFORM_COLOR}
          aria-label="语音输入波形"
        />
      </div>
      {continuous ? (
        <button
          type="button"
          data-testid="ai-voice-toggle"
          aria-label="结束语音对话"
          title="结束语音对话"
          onClick={onStopConversation}
          className="flex size-6 shrink-0 items-center justify-center rounded-full border border-line text-dim hover:bg-raised hover:text-fg"
        >
          <Square className="size-3 fill-current" strokeWidth={1.75} />
        </button>
      ) : null}
    </div>
  );
}
