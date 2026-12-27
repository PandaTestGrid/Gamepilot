/** A duplex call owns its scroll area and controls, independent of the chat history. */
import type { ReactNode } from 'react';

import { useLiveVideoStore } from '@/stores/liveVideo.store';
import { AiAvatarSwitch } from '../avatar/AiAvatarSwitch';
import { AiLiveAvatar } from '../avatar/AiLiveAvatar';
import { AiLiveInstruction } from './AiLiveInstruction';
import { AiLiveOperations } from './AiLiveOperations';
import { AiLiveTranscript } from './AiLiveTranscript';
import { AiLiveVoiceConversation } from './AiLiveVoiceConversation';
import { AiTaskQueue } from '../tasks/AiTaskQueue';
import { useAvatarCharacter } from '../avatar/use-avatar-character';

export function AiLiveCall(): ReactNode {
  const textOnly = useLiveVideoStore((state) => state.textOnly);
  const phase = useLiveVideoStore((state) => state.phase);
  const model = useLiveVideoStore((state) => state.model);
  const entries = useLiveVideoStore((state) => state.transcript);
  const captionIssue = useLiveVideoStore((state) => state.captionIssue);
  const analyser = useLiveVideoStore((state) => state.analyser);
  const outputAnalyser = useLiveVideoStore((state) => state.outputAnalyser);
  const activity = useLiveVideoStore((state) => state.activity);
  const feedback = useLiveVideoStore((state) => state.feedback);
  const interrupt = useLiveVideoStore((state) => state.interrupt);
  const stop = useLiveVideoStore((state) => state.stop);
  const taskOwner = useLiveVideoStore((state) => state.taskOwner);
  const [character, setCharacter] = useAvatarCharacter();

  return (
    <div className="min-h-0 flex-1 overflow-auto" data-testid="ai-live-call">
      <div className="mx-auto flex h-full min-h-[300px] w-full max-w-[520px] flex-col [container-type:size]">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col px-3 pt-2">
          <AiLiveOperations activity={activity} feedback={feedback} />
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 py-2">
            <AiAvatarSwitch value={character} onChange={setCharacter} />
            <AiLiveAvatar phase={phase} outputAnalyser={outputAnalyser} kind={character} />
          </div>
          <div className="h-[clamp(72px,28cqh,156px)] min-w-0 shrink-0">
            <AiLiveTranscript entries={entries} phase={phase} model={model} issue={captionIssue} />
          </div>
        </div>
        <div className="flex min-h-0 min-w-0 shrink-0 flex-col gap-3 px-3 pt-2 pb-3">
          <AiLiveVoiceConversation
            textOnly={textOnly}
            phase={phase}
            analyser={analyser}
            hasTask={Boolean(activity)}
            onInterrupt={interrupt}
            onStop={() => void stop()}
          />
          <div className="min-w-0">
            {taskOwner ? <AiTaskQueue owner={taskOwner} /> : null}
            <AiLiveInstruction />
          </div>
        </div>
      </div>
    </div>
  );
}
