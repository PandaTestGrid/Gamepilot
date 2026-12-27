/** A duplex child action batch belongs to its parent. Keep the input lease until the worker exits. */
import { agentCancel, agentTasks } from '@/lib/rpc';
import { sleep } from './agent-tool-utils';

export async function waitForDelegatedActions(taskId: string, signal?: AbortSignal): Promise<void> {
  let cancelled = false;
  const cancel = () => {
    if (cancelled) return;
    cancelled = true;
    void agentCancel(taskId).catch(() => undefined);
  };
  signal?.addEventListener('abort', cancel, { once: true });
  if (signal?.aborted) cancel();
  try {
    for (;;) {
      const task = (await agentTasks(taskId)).tasks.find((item) => item.id === taskId);
      if (!task) throw new Error('后台任务已丢失');
      if (task.status === 'cancelled' || task.status === 'failed') {
        throw new Error(task.error || '后台任务已取消');
      }
      if (task.status === 'done') return;
      await sleep(200);
    }
  } catch (error) {
    cancel();
    throw error;
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
}
