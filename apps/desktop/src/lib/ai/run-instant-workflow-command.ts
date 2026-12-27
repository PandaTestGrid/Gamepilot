import { runStart, runStatus, runStop } from '@/lib/rpc';
import type { InstantCommand } from './instant-commands';

export async function runInstantWorkflowCommand(
  command: InstantCommand, deviceId: string, signal: AbortSignal, targetIsCurrent: () => boolean,
): Promise<string> {
  const checkTarget = () => {
    signal.throwIfAborted();
    if (!targetIsCurrent()) throw new Error('当前设备或工作流已切换');
  };
  const workflowName = (root: string) => root.split(/[\\/]/).filter(Boolean).pop() || '当前工作流';
  checkTarget();
  const status = await runStatus(deviceId);
  checkTarget();
  if (command === 'stop') {
    const roots = [...new Set(status.runningWorkflowRoots.filter(Boolean))];
    if (!roots.length) return '当前没有运行中的工作流';
    for (const root of roots) {
      checkTarget();
      await runStop(deviceId, root);
    }
    return `已停止工作流：${roots.map(workflowName).join('、')}`;
  }
  if (status.running) {
    const names = status.runningWorkflowRoots.map(workflowName);
    if (command === 'start') return names.length ? `已在运行：${names.join('、')}` : '已在运行当前工作流';
    return names.length ? `正在运行：${names.join('、')}` : '正在运行当前工作流';
  }
  if (command === 'status') return '当前没有运行中的工作流';
  await runStart(deviceId);
  return '已开始运行当前工作流';
}
