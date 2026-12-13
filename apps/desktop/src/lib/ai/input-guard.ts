/**
 * AI 控制前的输入锁检查：
 * - 引擎后台任务/工作流正在跑 → 拒绝，避免两路输入打架；
 * - 前端已有手动/其他所有者 → 拒绝并说明是谁；
 * - 成功则把锁记到 AI 名下，动作结束后释放。
 */
import { agentTasks, runStatus } from '@/lib/rpc';
import { useInputLockStore } from '@/stores/inputLock.store';

export async function acquireDeviceInput(deviceId: string): Promise<void> {
  const tasks = (await agentTasks()).tasks;
  const background = tasks.find(
    (task) => task.deviceId === deviceId && (task.status === 'running' || task.status === 'queued'),
  );
  if (background) {
    throw new Error(`设备输入被「后台任务 ${background.id}」占用，先停止它再操作`);
  }
  const status = await runStatus(deviceId);
  if (status.running) {
    throw new Error('设备输入被「工作流快环」占用，先停止运行再操作');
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
}

export function releaseDeviceInput(deviceId: string): void {
  useInputLockStore.getState().release(deviceId, 'agent');
}
