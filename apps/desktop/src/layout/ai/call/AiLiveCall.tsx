/** Realtime duplex call view: shared phone-call layout with live stores. */
import type { ReactNode } from 'react';

import { useLiveVideoStore } from '@/stores/liveVideo.store';
import { AiTaskQueue } from '../tasks/AiTaskQueue';
import { AiCallAvatar } from './AiCallAvatar';
import { AiCallShell } from './AiCallShell';
import { AiLiveInstruction } from './AiLiveInstruction';
import { AiLiveTranscript } from './AiLiveTranscript';
import { AiLiveVoiceConversation } from './AiLiveVoiceConversation';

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

  return (
    <AiCallShell
      testId="ai-live-call"
      activity={activity}
      feedback={feedback}
      avatar={<AiCallAvatar phase={phase} outputAnalyser={outputAnalyser} />}
      transcript={<AiLiveTranscript entries={entries} phase={phase} model={model} issue={captionIssue} />}
      controls={(
        <AiLiveVoiceConversation
          textOnly={textOnly}
          phase={phase}
          analyser={analyser}
          hasTask={Boolean(activity)}
          onInterrupt={interrupt}
          onStop={() => void stop()}
        />
      )}
      composer={(
        <>
          {taskOwner ? <AiTaskQueue owner={taskOwner} /> : null}
          <AiLiveInstruction />
        </>
      )}
    />
  );
}
