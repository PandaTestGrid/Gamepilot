/** Typed call instructions: live store binding around the shared instruction row. */
import type { ReactNode } from 'react';

import type { AgentTaskMode } from '@/lib/ai/agent-task-scheduler';
import { useChatStore } from '@/stores/chat.store';
import { useLiveVideoStore } from '@/stores/liveVideo.store';
import { AiCallInstruction } from './AiCallInstruction';

export function AiLiveInstruction(): ReactNode {
  const submitInstruction = useLiveVideoStore((state) => state.submitInstruction);
  const owner = useLiveVideoStore((state) => state.taskOwner);
  const activity = useLiveVideoStore((state) => state.activity);
  const active = useChatStore((state) => state.tasks.active);
  const current = active?.owner === owner ? active : null;

  return (
    <AiCallInstruction
      busy={Boolean(owner && (current || activity))}
      canSteer={Boolean(current?.steerable && !current.stopping)}
      {...(current?.id ? { taskId: current.id } : {})}
      submit={(text, mode: AgentTaskMode) => {
        if (useLiveVideoStore.getState().phase === 'connecting') return false;
        if (mode === 'queue') submitInstruction(text);
        else submitInstruction(text, true, mode);
        return true;
      }}
    />
  );
}
