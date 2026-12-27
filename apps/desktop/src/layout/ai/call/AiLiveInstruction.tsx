/** Typed call instructions have their own draft and the same submission modes as chat. */
import { type ReactNode, useState } from 'react';

import type { AgentTaskMode } from '@/lib/ai/agent-task-scheduler';
import { useChatStore } from '@/stores/chat.store';
import { useDryRunStore } from '@/stores/dryRun.store';
import { useLiveVideoStore } from '@/stores/liveVideo.store';
import { AiComposerActiveModes } from '../composer/AiComposerActiveModes';
import { AiTaskSendControls } from '../tasks/AiTaskSendControls';

export function AiLiveInstruction(): ReactNode {
  const [draft, setDraft] = useState('');
  const submitInstruction = useLiveVideoStore((state) => state.submitInstruction);
  const owner = useLiveVideoStore((state) => state.taskOwner);
  const activity = useLiveVideoStore((state) => state.activity);
  const active = useChatStore((state) => state.tasks.active);
  const current = active?.owner === owner ? active : null;
  const dryRun = useDryRunStore((state) => state.enabled);
  const toggleDryRun = useDryRunStore((state) => state.toggle);

  const submit = (mode: AgentTaskMode = 'queue'): void => {
    if (!draft.trim() || useLiveVideoStore.getState().phase === 'connecting') return;
    if (mode === 'queue') submitInstruction(draft);
    else submitInstruction(draft, true, mode);
    setDraft('');
  };

  return (
    <div
      className="flex min-w-0 items-center gap-2 rounded-md border border-line bg-panel px-2 py-1 focus-within:border-brand/70"
      data-testid="ai-chat-composer"
    >
      <AiComposerActiveModes dryRun={dryRun} onDryRunOff={toggleDryRun} />
      <textarea
        aria-label="通话指令"
        data-testid="ai-chat-input"
        placeholder="输入指令"
        rows={1}
        value={draft}
        spellCheck={false}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            submit();
          }
        }}
        className="min-w-0 flex-1 resize-none bg-transparent text-body leading-6 text-fg outline-none placeholder:text-dim"
      />
      <AiTaskSendControls inCall busy={Boolean(owner && (current || activity))} hasDraft={Boolean(draft.trim())}
        canSteer={Boolean(current?.steerable && !current.stopping)} taskId={current?.id} submit={submit} />
    </div>
  );
}
