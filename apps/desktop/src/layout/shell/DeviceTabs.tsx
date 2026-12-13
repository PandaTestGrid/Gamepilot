/**
 * 顶部条：设备标签（左）+ 引擎状态（右）。
 *
 * 多设备的核心入口（DESIGN.md §4.6）：
 *   - 每个「已连接」设备一个标签（状态点 + 名称）；**帧率只在底栏指标行显示一处**
 *   - 点击 = 切换活动设备（状态图/事件/识别器/底栏一起跟着切）
 *   - 双击 = 在独立窗口打开该设备画面（Tauri 多窗口）
 *   - 右键菜单：断开 / 复制 URI / 独立窗口
 *   - 标签后面紧跟「添加设备」，和标签是同一排（不再跑到标题栏最右边的图标组里）
 *
 * 它现在只负责设备标签这一行（UE 里更接近「打开的项目 / 文档」标签条）：
 * **菜单栏 / 主工具栏 / 面板开关 / 引擎状态**分别移到 `MenuBar` 与 `MainToolbar`，
 * 这一行不再重复放它们。
 */
import { MonitorUp, Plus, Usb, Wifi, X } from 'lucide-react';
import { type ReactNode } from 'react';

import { taskName } from '@/lib/workflow/task-name';
import { StatusDot, type DotTone } from '@/layout/shell/PanelShell';
import { isWirelessDevice } from '@/lib/device/device-kinds';
import { deviceRunLabel } from '@/lib/flow/flow-run-attribution';
import { jumpToDeviceAndWorkflow } from '@/lib/flow/jump-to-run';
import { cn } from '@/lib/utils';
import { useSwitchWireless } from '@/lib/hooks/use-switch-wireless';
import { openPaneWindow } from '@/lib/window/windows';
import { useDeviceStore } from '@/stores/device.store';
import { useSessionStore } from '@/stores/session.store';
import { useUiStore } from '@/stores/ui.store';

const TONE: Record<string, DotTone> = {
  connected: 'confirmed',
  connecting: 'pending',
  failed: 'failed',
};

export function DeviceTabs(): ReactNode {
  const devices = useDeviceStore((state) => state.devices);
  const activeId = useDeviceStore((state) => state.activeId);
  const setActive = useDeviceStore((state) => state.setActive);
  const disconnect = useSessionStore((state) => state.disconnect);
  // fps 必须读会话里的实时帧：device.fps 没人更新，之前标签永远显示 0fps
  const runningWorkflowRoots = useSessionStore((state) => state.runningWorkflowRoots);
  const markWindowed = useDeviceStore((state) => state.markWindowed);
  const { switchingId, canSwitch, switchWireless } = useSwitchWireless();
  const connected = devices.filter(
    (device) => device.status === 'connected' || device.status === 'connecting',
  );
  const executingCount = connected.filter(
    (device) => (runningWorkflowRoots[device.id] ?? []).length > 0,
  ).length;

  return (
    <div className="flex h-full min-w-0 items-center gap-1 overflow-hidden px-1">
      <div className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
        {connected.map((device) => {
          const active = device.id === activeId;
          const liveRoots = runningWorkflowRoots[device.id] ?? [];
          const liveName = deviceRunLabel(liveRoots.map(taskName));
          const live = Boolean(liveName);
          return (
            <div
              key={device.id}
              data-testid={`device-tab-${device.id}`}
              className={cn(
                'group flex h-5 min-w-0 items-center gap-1.5 rounded-sm pr-1 pl-2',
                active ? 'bg-active text-fg' : 'text-dim hover:bg-raised',
              )}
            >
              <button
                type="button"
                onClick={() => {
                  const runningRoot = liveRoots[0];
                  if (runningRoot) {
                    jumpToDeviceAndWorkflow(device.id, runningRoot);
                  } else {
                    setActive(device.id);
                  }
                }}
                onDoubleClick={() => void openDeviceScreenWindow(device.id, markWindowed)}
                title={
                  live
                    ? `${device.name} · 运行中 · ${liveRoots.map(taskName).join('、')}\n单击跳转到这台设备和脚本 · 双击独立窗口`
                    : `${device.uri}\n单击切换 · 双击独立窗口`
                }
                className="flex min-w-0 items-center gap-1.5"
              >
                <StatusDot tone={TONE[device.status] ?? 'idle'} />
                <span className="min-w-0 truncate text-body">{device.name}</span>
                {isWirelessDevice(device) ? (
                  <span
                    role="img"
                    aria-label="无线连接"
                    title="无线连接（adb over Wi-Fi）"
                    className="flex shrink-0 items-center text-brand"
                  >
                    <Wifi className="size-3" />
                  </span>
                ) : canSwitch(device) ? (
                  <span
                    role="img"
                    aria-label="USB 连接"
                    title="USB 连接"
                    className="flex shrink-0 items-center text-dim"
                  >
                    <Usb className="size-3" />
                  </span>
                ) : null}
                {live ? (
                  <span className="max-w-[8rem] shrink-0 truncate text-badge">{liveName}</span>
                ) : (
                  <span className="shrink-0 text-badge text-faint">
                    {/* 帧率只在底栏那一处显示（这里以前也写一遍，一格画面同时看到三个 31fps） */}
                    {device.status === 'connecting'
                      ? '连接中…'
                      : device.status === 'failed'
                        ? '连接失败'
                        : device.status === 'connected'
                          ? null
                          : '未连接'}
                  </span>
                )}
              </button>
              {canSwitch(device) ? (
                <button
                  type="button"
                  aria-label={`切换无线 ${device.name}`}
                  title="切换到无线（adb over Wi-Fi），之后可以拔掉 USB 线"
                  onClick={(event) => {
                    event.stopPropagation();
                    switchWireless(device);
                  }}
                  disabled={switchingId === device.id}
                  className="flex shrink-0 items-center gap-1 text-badge text-dim hover:text-brand disabled:opacity-50"
                >
                  <Wifi className={cn('size-3', switchingId === device.id && 'animate-pulse')} />
                  无线
                </button>
              ) : null}
              <button
                type="button"
                title="在独立窗口打开"
                onClick={() => void openDeviceScreenWindow(device.id, markWindowed)}
                className="hidden shrink-0 opacity-0 group-hover:opacity-100 sm:flex"
              >
                <MonitorUp className="size-3 text-dim hover:text-fg" />
              </button>
              <button
                type="button"
                title="断开"
                onClick={() => void disconnect(device.id)}
                className="hidden shrink-0 opacity-0 group-hover:opacity-100 sm:flex"
              >
                <X className="size-3 text-dim hover:text-failed" />
              </button>
            </div>
          );
        })}
        <button
          type="button"
          data-testid="device-add"
          aria-label="添加设备"
          title="添加设备（Android / iPhone / 本机窗口）"
          onClick={() => useUiStore.getState().toggleDevicePopover(true)}
          className="flex size-5 shrink-0 items-center justify-center rounded-sm text-dim hover:bg-raised hover:text-fg"
        >
          <Plus className="size-3.5" strokeWidth={1.75} />
        </button>
      </div>
      <span className="min-w-0 max-w-[11rem] shrink truncate text-badge text-faint">
        {executingCount > 0
          ? `${connected.length} 台已连接 · ${executingCount} 台在执行`
          : `${connected.length} 台已连接`}
      </span>
    </div>
  );
}

async function openDeviceScreenWindow(
  deviceId: string,
  markWindowed: (id: string, windowed: boolean) => void,
): Promise<void> {
  try {
    await openPaneWindow('screen', deviceId);
    markWindowed(deviceId, true);
  } catch (error) {
    useSessionStore.setState({
      error: error instanceof Error ? error.message : `无法打开独立窗口：${String(error)}`,
    });
  }
}
