/**
 * 画面栏空态：没有可用设备时的引导，以及「画面已移到独立窗口」的占位。
 */
import type { ReactNode } from 'react';

import { connectableDevices } from '@/lib/device/device-kinds';
import { StatusDot } from '@/layout/shell/PanelShell';
import { formatResolution } from '@/lib/format';
import { closePaneWindow } from '@/lib/window/windows';
import { useDeviceStore } from '@/stores/device.store';
import { useSessionStore } from '@/stores/session.store';
/**
 * 「画面已经在独立窗口」占位：主窗口不再重复画一路投屏。
 *
 * 这台设备的画面还在推（独立窗口在看），但主窗口这里不再拉帧，
 * 留一个明确的入口让人把窗口切回来 / 再打开一次。
 */
export function SeparatedWindowNotice({
  deviceId,
  deviceName,
  onOpen,
}: {
  deviceId: string;
  deviceName: string;
  onOpen: () => void;
}): ReactNode {
  const bringBack = useDeviceStore((state) => state.markWindowed);
  return (
    <div
      data-testid="screen-in-separate-window"
      className="flex h-full flex-col items-center justify-center gap-2 overflow-auto bg-[#0b0d12] px-4 text-faint"
    >
      <span className="text-panelhead text-dim">画面在独立窗口</span>
      <p className="max-w-[420px] text-center text-badge">
        {deviceName} 的投屏已经移到独立窗口 · 关闭独立窗口不影响运行
      </p>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onOpen}
          className="h-7 rounded-sm bg-brand px-4 text-body font-medium text-[#0b0d12] hover:opacity-90"
        >
          切换到独立窗口
        </button>
        <button
          type="button"
          onClick={() => {
            // 先关独立窗口（Rust 会回调 pane-window-closed，主窗口据此复位 windowed 并恢复拉帧）；
            // 命令失败时也照样复位，别让画面卡在"已经在别处"的占位上。
            void closePaneWindow('screen', deviceId).finally(() => bringBack(deviceId, false));
          }}
          title="关掉独立窗口，把画面收回这里"
          className="h-7 rounded-sm border border-line px-3 text-body text-dim hover:bg-raised hover:text-fg"
        >
          收回主窗口
        </button>
      </div>
    </div>
  );
}

export function EmptyState({ onOpenPanel }: { onOpenPanel: () => void }): ReactNode {
  const devices = useDeviceStore((state) => state.devices);
  const connect = useSessionStore((state) => state.connect);
  const discovered = connectableDevices(devices)
    .filter((device) => device.status !== 'connected')
    .slice(0, 4);

  return (
    // 画面区可上下拖，拖矮时空态会超高：给滚动条。
    // m-auto + 受限宽度：空间够就水平垂直都居中；超出时从顶部开始滚（不会被裁掉）。
    <div className="flex h-full flex-col overflow-auto">
      <div className="m-auto flex w-full max-w-[420px] flex-col items-center gap-3 px-4 py-2">
        <span className="text-panelhead text-dim">还没有连接设备</span>
        <p className="text-center text-badge text-faint">
          点下面列表里的一台设备直接连上 · 安卓先在手机上允许 USB 调试
        </p>
        <button
          type="button"
          onClick={onOpenPanel}
          title="打开设备面板：搜索、按来源分类、手动输 URI"
          className="h-7 rounded-sm bg-brand px-4 text-body font-medium text-[#0b0d12] hover:opacity-90"
        >
          连接设备
        </button>
        <div className="w-full text-badge text-faint">
          {discovered.length > 0 && <div className="mb-1 text-dim">已发现</div>}
          {/* 点一行 = 直接连它（以前点了只是打开设备面板，“没真的连上”，用户反馈过） */}
          {discovered.map((device) => {
            const connecting = device.status === 'connecting';
            return (
              <button
                key={device.id}
                type="button"
                disabled={connecting}
                onClick={() => void connect(device.id, device.uri)}
                title={`${device.uri}\n点一下直接连接`}
                className="flex h-[26px] w-full items-center gap-2 px-1 text-left hover:bg-raised disabled:cursor-wait disabled:opacity-70"
              >
                <StatusDot tone={device.status === 'failed' ? 'failed' : connecting ? 'pending' : 'idle'} />
                <span className="min-w-0 flex-1 truncate text-body text-fg">{device.name}</span>
                <span>{formatResolution(device.resolution)}</span>
                <span className="text-dim">{connecting ? '连接中…' : '→'}</span>
              </button>
            );
          })}
          {discovered.length === 0 && (
            <div className="px-1 py-2">还没发现设备 · 确认手机已插好并允许 USB 调试</div>
          )}
        </div>
      </div>
    </div>
  );
}
