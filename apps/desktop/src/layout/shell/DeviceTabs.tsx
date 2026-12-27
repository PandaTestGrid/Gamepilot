/**
 * 设备标签：一台已连接设备 = 一个标签。
 *
 * 两种形态：
 *   - `inline`：画面面板头里的编辑器式标签条（单独占功能工具栏上面一行，见 ScreenPane）。
 *     激活标签圆角高亮、操作常显；未激活标签悬停时才浮出操作。
 *     不换行：宽度随名字伸缩（9–13rem），先整体收窄再横向滚动，不会压成只剩一个点。
 *   - 默认（bar）：独立渲染的一条顶部栏，带「N 台已连接」计数，供独立窗口/测试使用。
 *
 * 交互不变（DESIGN.md §4.6）：
 *   - 点击 = 切换活动设备；双击 = 在独立窗口打开
 *   - 悬停/激活时：切换无线（USB 安卓）、独立窗口、断开
 */
import { MonitorUp, Usb, Wifi, X } from 'lucide-react';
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

const TONE: Record<string, DotTone> = {
  connected: 'confirmed',
  connecting: 'pending',
  failed: 'failed',
};

export function DeviceTabs({
  inline = false,
  trailing,
}: {
  readonly inline?: boolean;
  /** 排在最后一个标签后面的入口（画面面板头里的「添加设备」＋），跟着标签一起伸缩/滚动。 */
  readonly trailing?: ReactNode;
} = {}): ReactNode {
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
    <div
      data-testid={inline ? 'device-tabs-inline' : 'device-tabs'}
      className={
        inline
          ? 'flex min-w-0 shrink items-center gap-1'
          : 'flex h-full min-w-0 items-center gap-1 overflow-hidden px-1'
      }
    >
      {connected.map((device) => {
        const active = device.id === activeId;
        const liveRoots = runningWorkflowRoots[device.id] ?? [];
        const liveName = deviceRunLabel(liveRoots.map(taskName));
        const live = Boolean(liveName);
        const actions = (
          <>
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
                className={cn(
                  'flex shrink-0 items-center gap-1 text-badge text-dim hover:text-brand disabled:opacity-50',
                  inline && 'size-4 justify-center',
                )}
              >
                <Wifi className={cn('size-3', switchingId === device.id && 'animate-pulse')} />
                <span className={inline ? 'hidden' : undefined}>无线</span>
              </button>
            ) : null}
            <button
              type="button"
              title="在独立窗口打开"
              onClick={() => void openDeviceScreenWindow(device.id, markWindowed)}
              className={
                inline
                  ? 'flex size-4 shrink-0 items-center justify-center'
                  : 'hidden shrink-0 opacity-0 group-hover:opacity-100 sm:flex'
              }
            >
              <MonitorUp className="size-3 text-dim hover:text-fg" />
            </button>
            <button
              type="button"
              title="断开"
              onClick={() => void disconnect(device.id)}
              className={
                inline
                  ? 'flex size-4 shrink-0 items-center justify-center'
                  : 'hidden shrink-0 opacity-0 group-hover:opacity-100 sm:flex'
              }
            >
              <X className="size-3 text-dim hover:text-failed" />
            </button>
          </>
        );
        return (
          <div
            key={device.id}
            data-testid={`device-tab-${device.id}`}
            className={cn(
              'group flex min-w-0 items-center',
              inline
                ? cn('relative h-[22px] max-w-[13rem] rounded-md', active ? 'shrink-0' : 'min-w-[9rem] shrink')
                : 'h-5 min-w-0 rounded-sm',
              active ? 'bg-active text-fg' : 'text-dim hover:bg-raised hover:text-fg',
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
                  : `${device.name}\n${device.uri}\n单击切换 · 双击独立窗口`
              }
              className={cn('flex h-full min-w-0 items-center gap-1.5', inline ? 'pl-2 pr-1' : 'pr-1 pl-2')}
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
            {inline ? (
              active ? (
                // 激活标签（编辑器里的当前标签）：操作常显，排在名字右边
                <span className="flex h-full shrink-0 items-center gap-0.5 pr-1">{actions}</span>
              ) : (
                // 未激活标签：平时不占宽度，悬停时浮在右侧，把空间留给设备名
                <span className="absolute top-0 right-0 hidden h-full items-center gap-0.5 rounded-r-md bg-raised pr-1 pl-1.5 group-hover:flex">
                  {actions}
                </span>
              )
            ) : (
              <span className="flex items-center">{actions}</span>
            )}
          </div>
        );
      })}
      {trailing}
      {inline ? null : (
        <span className="min-w-0 max-w-[11rem] shrink truncate text-badge text-faint">
          {executingCount > 0
            ? `${connected.length} 台已连接 · ${executingCount} 台在执行`
            : `${connected.length} 台已连接`}
        </span>
      )}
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
