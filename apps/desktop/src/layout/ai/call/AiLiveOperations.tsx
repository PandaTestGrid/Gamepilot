/** Device actions are neither spoken captions nor the microphone's listening state. */
import { Bot, MousePointer2 } from 'lucide-react';
import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';
import { useChatStore, type ChatMessage } from '@/stores/chat.store';

const AGENT_FEEDBACK = new Set([
  'Agent 任务已完成',
  '任务已取消',
  '任务已暂停',
  '任务已停止',
  '任务失败',
]);

function latestUserText(messages: readonly ChatMessage[]): string | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role === 'user' && message.text.trim()) return message.text.trim();
  }
  return null;
}

function latestAgentProgress(messages: readonly ChatMessage[]): string | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message) continue;
    if (message.role === 'user') break;
    if (message.role === 'tool' && message.tool) {
      return message.tool.status === 'running' ? `${message.tool.label}…` : message.tool.label;
    }
    if (message.role === 'assistant' && message.text.trim()) {
      const text = message.text.trim().replace(/\s+/g, ' ');
      return text.length > 80 ? `…${text.slice(-80)}` : text;
    }
  }
  return null;
}

function latestAgentResult(messages: readonly ChatMessage[]): string | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message) continue;
    if (message.role === 'user') break;
    if (message.role === 'assistant' && !message.streaming) {
      if (message.error) return message.error;
      if (message.text.trim()) return message.text.trim();
    }
  }
  return null;
}

export function AiLiveOperations({
  activity,
  feedback,
}: {
  readonly activity: string | null;
  readonly feedback: string | null;
}): ReactNode {
  const active = useChatStore((state) => state.tasks.active);
  const subtask = useChatStore((state) => state.subtask);
  const taskText = useChatStore((state) => latestUserText(state.messages));
  const progress = useChatStore((state) => latestAgentProgress(state.messages));
  const result = useChatStore((state) => latestAgentResult(state.messages));

  const finished = !active && feedback !== null && AGENT_FEEDBACK.has(feedback);
  const showAgentTask = Boolean(active) || finished;
  if (!activity && !feedback && !showAgentTask) return null;

  const taskMessage = active ? active.text : finished ? taskText : null;
  const agentDetail = progress && progress !== subtask ? progress : null;
  const agentResult = result && result !== taskMessage ? result : null;
  const status = active
    ? active.stopping
      ? 'stopping'
      : active.steering
        ? 'steering'
        : 'running'
    : feedback === '任务已暂停'
      ? 'paused'
      : feedback === '任务已取消' || feedback === '任务已停止'
        ? 'cancelled'
        : 'done';

  return (
    <div
      role="group"
      aria-label="设备操作"
      aria-live="polite"
      className={cn(
        'flex min-w-0 shrink-0 items-start gap-2 border-b border-line px-1 py-1 text-badge leading-4 select-text',
        showAgentTask && 'pb-1.5',
      )}
    >
      {showAgentTask ? (
        <Bot className="mt-0.5 size-3 shrink-0 text-brand" aria-hidden="true" />
      ) : (
        <MousePointer2 className="mt-0.5 size-3 shrink-0 text-dim" aria-hidden="true" />
      )}
      <div className="min-w-0 flex-1">
        {activity && (
          <p className="truncate text-brand" title={activity}>
            {activity}
            {!showAgentTask && subtask && subtask !== activity && (
              <span className="ml-2 text-dim">{subtask}</span>
            )}
          </p>
        )}
        {showAgentTask ? (
          <div data-testid="ai-live-agent-task" data-status={status} className="min-w-0">
            {taskMessage && (
              <p className="truncate text-fg" title={taskMessage}>
                {taskMessage}
              </p>
            )}
            {active ? (
              (subtask || agentDetail) ? (
                <p className="truncate text-dim" title={subtask ?? agentDetail ?? ''}>
                  {subtask ?? agentDetail}
                </p>
              ) : null
            ) : agentResult ? (
              <p className="line-clamp-4 whitespace-pre-wrap break-words text-dim" title={agentResult}>
                {agentResult}
              </p>
            ) : null}
          </div>
        ) : null}
        {feedback && (
          <p className="truncate text-dim" title={feedback}>
            {feedback}
          </p>
        )}
      </div>
    </div>
  );
}
