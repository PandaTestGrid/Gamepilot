import { CornerUpRight, Play, X } from 'lucide-react';
import type { ReactNode } from 'react';

import { useChatStore } from '@/stores/chat.store';
import { useToastStore } from '@/stores/toast.store';

const actionClass = 'grid size-6 shrink-0 place-items-center rounded text-dim hover:bg-raised hover:text-fg focus-visible:outline-1 focus-visible:outline-brand';

export function AiTaskQueue({ owner }: { readonly owner?: string }): ReactNode {
  const { active, queue } = useChatStore((state) => state.tasks);
  const promote = useChatStore((state) => state.promoteTask);
  const resume = useChatStore((state) => state.resumeTaskQueue);
  const remove = useChatStore((state) => state.removeTask);
  const items = queue.filter((item) => item.owner === owner);
  const localRun = active?.owner === owner ? active : null;
  if (!items.length && !localRun?.steering) return null;

  const notice = (error: string | undefined) => {
    if (error) useToastStore.getState().push(error, undefined, 'error');
  };

  return (
    <div className="mb-1.5 min-w-0 space-y-0.5 text-badge" aria-label="任务队列">
      {localRun?.steering ? <p role="status" className="px-2 py-0.5 text-dim">引导待生效</p> : null}
      {items.some((item) => item.paused) ? (
        <div className="flex items-center justify-between px-2 text-dim">
          <span>队列已暂停</span>
          <button type="button" aria-label="继续队列" title="继续队列" className={actionClass} onClick={() => notice(resume(owner))}>
            <Play className="size-3.5" />
          </button>
        </div>
      ) : null}
      {items.length ? (
        <ol className="max-h-28 space-y-0.5 overflow-y-auto" aria-label="待执行任务">
          {items.map((item) => (
            <li key={item.id} className="flex min-w-0 items-center gap-1 rounded-md bg-canvas px-2 py-0.5">
              <span className="shrink-0 text-[10px] text-faint">{item.replacing ? '等待交接' : '排队'}</span>
              <span className="min-w-0 flex-1 truncate text-fg" title={item.text || '截图'}>
                {item.text || '截图'}
              </span>
              {!item.replacing && item.text.trim() && localRun?.steerable && !localRun.stopping ? (
                <button type="button" className={actionClass} aria-label={`引导：${item.text}`} title="引导" onClick={() => {
                  const receipt = promote(item.id);
                  if (receipt.status === 'rejected') notice(receipt.message);
                }}>
                  <CornerUpRight className="size-3.5" />
                </button>
              ) : null}
              <button type="button" className={actionClass} aria-label={`移除：${item.text || '截图'}`} title="移除" onClick={() => remove(item.id)}>
                <X className="size-3.5" />
              </button>
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}
