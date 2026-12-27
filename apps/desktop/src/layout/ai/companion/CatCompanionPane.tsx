/** Talking-Tom-style 2D cat: pet it, then hold the button to hear your voice replayed. */
import { AudioLines, Mic, Volume2 } from 'lucide-react';
import type { KeyboardEvent, PointerEvent, ReactNode } from 'react';

import { cn } from '@/lib/utils';
import type { LiveVideoPhase } from '@/stores/liveVideo.store';
import { AiLiveAvatar } from '../avatar/AiLiveAvatar';
import { useVoiceRepeat, type VoiceRepeatPhase } from './use-voice-repeat';

const LABELS: Readonly<Record<VoiceRepeatPhase, string>> = {
  idle: '按住说话',
  recording: '正在听…',
  playing: '正在复读…',
};

export function CatCompanionPane(): ReactNode {
  const { phase, analyser, start, stop, cancel } = useVoiceRepeat();
  const avatarPhase: LiveVideoPhase =
    phase === 'recording' ? 'listening' : phase === 'playing' ? 'speaking' : 'idle';

  const begin = (event: PointerEvent<HTMLButtonElement>): void => {
    if (event.button !== 0) return;
    event.preventDefault();
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic pointers may not be capturable; keyboard and click still work.
    }
    start();
  };
  const finish = (): void => {
    stop();
  };
  const abort = (): void => {
    cancel();
  };
  const keyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if ((event.key !== ' ' && event.key !== 'Enter') || event.repeat) return;
    event.preventDefault();
    start();
  };
  const keyUp = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (event.key !== ' ' && event.key !== 'Enter') return;
    event.preventDefault();
    stop();
  };

  return (
    <div
      data-testid="ai-cat-pane"
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 overflow-hidden px-4 py-4"
    >
      <div className="flex min-h-0 w-full min-w-0 flex-1 items-center justify-center [container-type:size]">
        <AiLiveAvatar phase={avatarPhase} outputAnalyser={analyser} kind="cat" variant="stage" />
      </div>
      <button
        type="button"
        data-testid="cat-voice-repeat"
        aria-label="按住说话，松开学你说话"
        title="按住说话"
        onPointerDown={begin}
        onPointerUp={finish}
        onPointerCancel={abort}
        onLostPointerCapture={finish}
        onKeyDown={keyDown}
        onKeyUp={keyUp}
        onContextMenu={(event) => event.preventDefault()}
        className={cn(
          'flex h-10 min-w-[8.5rem] shrink-0 touch-none items-center justify-center gap-2 rounded-full border px-5 text-badge transition-colors select-none focus-visible:outline-1 focus-visible:outline-brand',
          phase === 'idle'
            ? 'border-line bg-panel text-fg hover:border-brand/50 hover:bg-raised'
            : 'border-brand/60 bg-brand/15 text-brand',
        )}
      >
        {phase === 'recording' ? (
          <AudioLines className="size-4 animate-pulse" aria-hidden="true" />
        ) : phase === 'playing' ? (
          <Volume2 className="size-4" aria-hidden="true" />
        ) : (
          <Mic className="size-4" aria-hidden="true" />
        )}
        <span>{LABELS[phase]}</span>
      </button>
    </div>
  );
}
