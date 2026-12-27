/** Shared typed-instruction row used by both call variants (same style as chat). */
import { type ReactNode, useState } from 'react';

import type { AgentTaskMode } from '@/lib/ai/agent-task-scheduler';
import { useDryRunStore } from '@/stores/dryRun.store';
import { AiComposerActiveModes } from '../composer/AiComposerActiveModes';
import { AiTaskSendControls } from '../tasks/AiTaskSendControls';

export interface AiCallInstructionProps {
  readonly busy?: boolean;
  readonly canSteer?: boolean;
  readonly taskId?: string;
  /** Return false to keep the draft (e.g. the call is still connecting). */
  readonly submit: (text: string, mode: AgentTaskMode) => boolean | void;
  readonly placeholder?: string;
  readonly ariaLabel?: string;
}

export function AiCallInstruction({
  busy = false,
  canSteer = false,
  taskId,
  submit,
  placeholder = '输入指令',
  ariaLabel = '通话指令',
}: AiCallInstructionProps): ReactNode {
  const [draft, setDraft] = useState('');
  const dryRun = useDryRunStore((state) => state.enabled);
  const toggleDryRun = useDryRunStore((state) => state.toggle);
  const send = (mode: AgentTaskMode): void => {
    const text = draft.trim();
    if (!text || submit(text, mode) === false) return;
    setDraft('');
  };
  return (
    <div
      data-testid="ai-chat-composer"
      className="flex min-w-0 items-center gap-2 rounded-md border border-line bg-panel px-2 py-1 focus-within:border-brand/70"
    >
      <AiComposerActiveModes dryRun={dryRun} onDryRunOff={toggleDryRun} />
      <textarea
        aria-label={ariaLabel}
        data-testid="ai-chat-input"
        placeholder={placeholder}
        rows={1}
        value={draft}
        spellCheck={false}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            send('queue');
          }
        }}
        className="min-w-0 flex-1 resize-none bg-transparent text-body leading-6 text-fg outline-none placeholder:text-dim"
      />
      <AiTaskSendControls
        inCall
        busy={busy}
        hasDraft={draft.trim().length > 0}
        canSteer={canSteer}
        {...(taskId ? { taskId } : {})}
        submit={send}
      />
    </div>
  );
}
