/** 返回/桌面/最近任务（`nav-keys.ts`）。单画面在 `ScreenPane` 下；多开在当前设备格内。模式开关在面板头。 */
import { House, Layers, Undo2 } from 'lucide-react';
import { type ReactNode } from 'react';

import { navKeysFor, type NavKeyId } from '@/features/device/controls/nav-keys';
import { GhostButton } from '@/layout/shell/PanelShell';
import { cn } from '@/lib/utils';
import { useSessionStore } from '@/stores/session.store';
import { useUiStore } from '@/stores/ui.store';
import type { DeviceKind } from '@/types';

const ICONS: Record<NavKeyId, ReactNode> = {
  back: <Undo2 className="size-3" />,
  home: <House className="size-3" />,
  recents: <Layers className="size-3" />,
};
const COMPACT_ICONS: Record<NavKeyId, ReactNode> = {
  back: <Undo2 className="size-2.5" />,
  home: <House className="size-2.5" />,
  recents: <Layers className="size-2.5" />,
};

export function DeviceControls({
  deviceId,
  deviceName,
  kind,
  variant = 'bar',
}: {
  deviceId: string;
  deviceName: string;
  /** 哪台设备：实体键随平台不同（iOS 只有主页，macOS 窗口一个都没有） */
  kind: DeviceKind;
  /** inline：画面栏面板头 / 浮动工具（纯图标）；bar：独立控制条；strip：并入画面下方帧信息栏的小号控件 */
  variant?: 'bar' | 'inline' | 'strip';
}): ReactNode {
  const ready = useSessionStore((state) => Boolean(state.ready[deviceId]));
  const pressKey = useSessionStore((state) => state.pressKey);
  const controlMode = useUiStore((state) => state.controlMode);
  const keys = navKeysFor(kind);

  // 没有实体键的平台（macOS / Windows 本机窗口）：整条不渲染。
  // 顶部面板头已经有设备名，再挂一条「没有实体导航键」只会白占画面高度（用户反馈：没用）。
  if (keys.length === 0) {
    return null;
  }

  // 状态行里的一句话要短（长了会把控制条挤成两排），完整原因在按钮的 title 里
  const blocked = ready ? null : `${deviceName} 未连接 · 先连设备`;

  if (variant === 'strip') {
    // 画面脚栏里的小号控件：纯图标（不占文字宽度），提示语放在脚栏右侧。
    return (
      <div
        data-testid="device-controls"
        data-capture-keep
        role="group"
        aria-label="设备导航键"
        className="flex shrink-0 items-center"
      >
        {keys.map((item, index) => (
          <span key={item.id} className="flex items-center">
            {index > 0 && <span className="mx-0.5 h-2.5 w-px bg-line" />}
            <button
              type="button"
              aria-label={item.label}
              disabled={Boolean(blocked)}
              onClick={() => void pressKey(deviceId, item.id)}
              title={blocked ?? item.hint}
              className="flex size-4 items-center justify-center rounded-sm text-dim hover:bg-raised hover:text-fg disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-dim"
            >
              {COMPACT_ICONS[item.id]}
            </button>
          </span>
        ))}
      </div>
    );
  }

  if (variant === 'inline') {
    return (
      <div
        data-testid="device-controls"
        data-capture-keep
        role="group"
        aria-label="设备导航键"
        className="flex items-center gap-0.5"
      >
        {keys.map((item) => (
          <GhostButton
            key={item.id}
            label={item.label}
            title={blocked ?? item.hint}
            disabled={Boolean(blocked)}
            onClick={() => void pressKey(deviceId, item.id)}
          >
            {ICONS[item.id]}
          </GhostButton>
        ))}
      </div>
    );
  }

  return (
    <div
      data-testid="device-controls"
      data-capture-keep
      role="group"
      aria-label="设备导航键"
      // 三栏网格：左 1fr · 中间按键 · 右 1fr 放提示 —— 两侧等宽，所以按键是**真居中**
      // （flex + justify-center 会被右边那句提示顶偏）。minmax(0,1fr) 让提示在窄面板里截断，
      // 而不是把按键挤出去；@container 控制提示什么时候让位。
      className="@container grid min-h-7 shrink-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-x-2 border border-line bg-panel px-2 py-0.5"
    >
      <span aria-hidden="true" />

      <span className="flex items-center">
        {keys.map((item, index) => (
          <span key={item.id} className="flex items-center">
            {index > 0 && <span className="mx-1 h-3 w-px bg-line" />}
            <GhostButton
              disabled={Boolean(blocked)}
              onClick={() => void pressKey(deviceId, item.id)}
              title={blocked ?? item.hint}
            >
              {ICONS[item.id]}
              {/* 多开时这条挤在一格画面下面：格子太窄就把文字收成图标（三键约 90px），
                  不然三个键（约 195px）会顶出格子。title 里仍有完整说明 */}
              <span className="hidden @[210px]:inline">{item.label}</span>
            </GhostButton>
          </span>
        ))}
      </span>

      <span
        className={cn(
          'min-w-0 truncate text-right text-badge',
          // 没连上时无论如何都要留着原因；连上了就只在够宽时显示操作提示
          blocked ? 'text-pending' : 'hidden text-faint @[620px]:inline',
        )}
      >
        {blocked ?? (controlMode ? '点画面=轻触 · 拖拽=滑动' : '控制已关：画面只用于框选/点选')}
      </span>
    </div>
  );
}
