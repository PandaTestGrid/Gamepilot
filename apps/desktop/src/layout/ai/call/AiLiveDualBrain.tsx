/** Small live status line for the opt-in slow brain. */
import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';
import { useDualBrainStore } from '@/stores/dualBrain.store';

export function AiLiveDualBrain(): ReactNode {
  const sessionId = useDualBrainStore((state) => state.sessionId);
  const status = useDualBrainStore((state) => state.status);
  const decision = useDualBrainStore((state) => state.decision);
  const summary = useDualBrainStore((state) => state.summary);
  const error = useDualBrainStore((state) => state.error);
  if (!sessionId) return null;

  const text = status === 'thinking'
    ? '慢脑思考中…'
    : status === 'error'
      ? `慢脑：${error || '失败'}`
      : status === 'ready' && summary
        ? `慢脑${decision === 'complete' ? '：已完成' : `：${summary}`}`
        : '慢脑待命';
  return (
    <div
      data-testid="ai-live-dual-brain"
      data-status={status}
      title={summary ?? error ?? text}
      className={cn(
        'flex min-w-0 shrink-0 items-center gap-1.5 border-b border-line px-1 py-1 text-[10px] leading-4',
        status === 'error' ? 'text-pending' : status === 'thinking' ? 'text-brand' : 'text-dim',
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          'size-1.5 shrink-0 rounded-full',
          status === 'thinking' ? 'bg-brand' : status === 'error' ? 'bg-pending' : 'bg-dim',
        )}
      />
      <span className="truncate">{text}</span>
    </div>
  );
}
