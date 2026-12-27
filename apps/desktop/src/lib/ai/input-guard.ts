/**
 * AI 控制前的输入锁检查：
 * - 引擎后台任务/工作流正在跑 → 拒绝，避免两路输入打架；
 * - 前端已有手动/其他所有者 → 拒绝并说明是谁；
 * - 成功则把锁记到 AI 名下，动作结束后释放。
 */
import { acquireAgentControl, agentTasks, releaseAgentControl, runStatus } from '@/lib/rpc';
import { createInputOwner } from '@/lib/input/input-owner';
import { useInputLockStore } from '@/stores/inputLock.store';
import { pointerSession } from '@/lib/window/ai-cursor';

export async function acquireDeviceInput(
  deviceId: string,
  owner = createInputOwner('agent'),
): Promise<void> {
  const tasks = (await agentTasks()).tasks;
  const background = tasks.find(
    (task) => task.deviceId === deviceId && (task.status === 'running' || task.status === 'queued'),
  );
  if (background) {
    throw new Error(`设备输入被「后台任务 ${background.id}」占用，先停止它再操作`);
  }
  const status = await runStatus(deviceId);
  if (status.running) {
    const names = status.runningWorkflowRoots
      .map((root) => root.split(/[\\/]/).filter(Boolean).pop() || root)
      .filter(Boolean);
    throw new Error(
      names.length > 0
        ? `设备输入被工作流「${names.join('、')}」占用（可能在定时/自动触发中），先停止运行再操作`
        : '设备输入被「工作流快环」占用，先停止运行再操作',
    );
  }
  const store = useInputLockStore.getState();
  const current = store.ownerOf(deviceId);
  // A cancelled run may still be unwinding. Never let a newer run re-enter its lock.
  if (current) {
    throw new Error(`设备输入被「${current.label || current.owner}」占用`);
  }
  if (!store.acquire(deviceId, 'agent', 'AI')) {
    throw new Error('设备输入正被其他操作占用');
  }
  try {
    const pointer = pointerSession(deviceId);
    if (pointer) await acquireAgentControl(deviceId, owner, pointer);
    else await acquireAgentControl(deviceId, owner);
  } catch (error) {
    store.release(deviceId, 'agent');
    throw new Error(
      `AI 无法接管设备：${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

export async function releaseDeviceInput(deviceId: string, owner: string): Promise<void> {
  useInputLockStore.getState().release(deviceId, 'agent');
  await releaseAgentControl(deviceId, owner).catch(() => undefined);
}
