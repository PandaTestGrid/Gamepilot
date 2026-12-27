/**
 * 画面功能区左侧（编辑器面包屑那一行的位置）：当前设备正在运行的工作流名字；
 * 空闲时退回显示当前打开的工作流名字（和顶部窗口标题同一个名字），让这一行始终有标题。
 */
import { type ReactNode } from 'react';

import { RunLiveDot } from '@/layout/shell/RunBusySpinner';
import { taskName } from '@/lib/workflow/task-name';
import { activeDevice, useDeviceStore } from '@/stores/device.store';
import { useSessionStore } from '@/stores/session.store';

export function ScreenRunLabel(): ReactNode {
  const activeId = useDeviceStore((state) => state.activeId);
  const devices = useDeviceStore((state) => state.devices);
  const roots = useSessionStore((state) =>
    activeId ? state.runningWorkflowRoots[activeId] : undefined,
  );
  const currentRoot = useSessionStore((state) => state.currentWorkflow?.root ?? '');
  const names = (roots ?? []).map(taskName).filter(Boolean);
  if (!activeId || names.length === 0) {
    const name = currentRoot ? taskName(currentRoot) : '';
    if (!name) return null;
    return (
      <span
        data-testid="screen-title-label"
        title={currentRoot}
        className="flex min-w-0 items-center px-2 text-badge text-dim"
      >
        <span className="min-w-0 truncate">{name}</span>
      </span>
    );
  }
  const device = activeDevice(devices, activeId);
  const joined = names.join('、');
  return (
    <span
      data-testid="screen-run-label"
      title={`${device ? `${device.name} · ` : ''}运行中 · ${joined}`}
      className="flex min-w-0 items-center gap-1.5 px-2 text-badge"
    >
      <RunLiveDot />
      <span className="shrink-0 text-brand">运行中</span>
      <span className="min-w-0 truncate text-fg">{joined}</span>
    </span>
  );
}