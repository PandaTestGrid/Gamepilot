/**
 * PC 本机窗口的「控制」连体按钮：左半开关画面控制（和移动端同一个 controlMode）；
 * 右半 ▾ 选控制方式：Windows 为前台控制 SendInput / 后台控制 SendMessage / 桌面应用 UIA；
 * macOS 为前台控制 CGEventPost / 后台控制 CGEventPostToPid。
 * 换方式 = 按新 URI 重连这个窗口（和设备弹层「本机窗口」的输入方式同一套，立刻生效）。
 */
import { Check, ChevronDown, MousePointerClick } from 'lucide-react';
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { useDismissOnOutside } from '@/lib/hooks/use-dismiss-on-outside';
import { cn } from '@/lib/utils';
import { useSessionStore } from '@/stores/session.store';
import { useUiStore } from '@/stores/ui.store';
import {
  isMacWindowUri,
  macWindowPostModeFromUri,
  windowPostModeFromUri,
  withMacWindowPostMode,
  withPostMode,
  type MacWindowPostMode,
  type WindowPostMode,
} from './window-post-mode';

type ControlPostMode = WindowPostMode | MacWindowPostMode;

const MODES: ReadonlyArray<{ readonly id: WindowPostMode; readonly label: string; readonly hint: string }> = [
  {
    id: 'global',
    label: '前台控制',
    hint: '前台输入（SendInput）：最可靠，但会激活目标窗口、抢鼠标/焦点',
  },
  {
    id: 'sync',
    label: '后台控制',
    hint: '后台同步消息（SendMessage）：不激活窗口、不抢焦点；游戏没反应就换「前台控制」',
  },
  {
    id: 'desktop',
    label: '桌面应用',
    hint: '桌面应用优先用 UI Automation；没命中时临时激活窗口使用系统输入，完成后还原焦点',
  },
];

const MAC_MODES: ReadonlyArray<{
  readonly id: MacWindowPostMode;
  readonly label: string;
  readonly hint: string;
}> = [
  {
    id: 'global',
    label: '前台控制',
    hint: '前台事件（CGEventPost）：会激活目标窗口并移动鼠标，结束后还原；最可靠',
  },
  {
    id: 'pid',
    label: '后台控制',
    hint: '后台直投（CGEventPostToPid）：不移动鼠标、不抢焦点；部分 App 会忽略，点了没反应就换「前台控制」',
  },
];

export function PcControlSplitButton({
  deviceId,
  uri,
  connected,
}: {
  readonly deviceId: string;
  readonly uri: string;
  readonly connected: boolean;
}): ReactNode {
  const controlMode = useUiStore((state) => state.controlMode);
  const toggleControl = useUiStore((state) => state.toggleControl);
  const disconnect = useSessionStore((state) => state.disconnect);
  const connect = useSessionStore((state) => state.connect);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ top: 0, left: 0 });
  const mac = isMacWindowUri(uri);
  const mode: ControlPostMode = mac ? macWindowPostModeFromUri(uri) : windowPostModeFromUri(uri);
  const modes: ReadonlyArray<{
    readonly id: ControlPostMode;
    readonly label: string;
    readonly hint: string;
  }> = mac ? MAC_MODES : MODES;

  useDismissOnOutside(open, () => setOpen(false), [root, menu]);

  // 菜单渲染到 body：停靠标签头会裁掉溢出内容，absolute 定位的菜单会被剪掉。
  useLayoutEffect(() => {
    if (!open) return;
    const place = (): void => {
      const bounds = root.current?.getBoundingClientRect();
      if (!bounds) return;
      const width = 132;
      setPosition({
        top: Math.max(8, Math.min(bounds.bottom + 4, window.innerHeight - 120)),
        left: Math.max(8, Math.min(bounds.left, window.innerWidth - width - 8)),
      });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [open]);

  const choose = (next: ControlPostMode): void => {
    setOpen(false);
    if (next === mode || !connected) return;
    const nextUri = mac
      ? withMacWindowPostMode(uri, next as MacWindowPostMode)
      : withPostMode(uri, next as WindowPostMode);
    // 先断开再连：post= 参数在建立会话时生效，旧会话不重连等于没改
    void disconnect(deviceId).then(() => connect(deviceId, nextUri));
  };

  return (
    <div ref={root} className="relative flex shrink-0 items-center" data-testid="pc-control-split-button">
      <button
        type="button"
        aria-pressed={controlMode}
        onClick={toggleControl}
        title={
          controlMode
            ? '控制已开启：画面上的点击/拖拽会发送到目标窗口（录制元素时自动让位）'
            : '控制已关闭：画面上的操作只用于框选/点选录制'
        }
        className={cn(
          'flex h-5 items-center gap-1 rounded-l-sm px-1.5 text-badge whitespace-nowrap',
          controlMode ? 'bg-active text-fg' : 'text-dim hover:bg-raised hover:text-fg',
        )}
      >
        <MousePointerClick className="size-3" />
        控制
      </button>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="控制方式"
        title="控制方式：前台 / 后台"
        onClick={() => setOpen((value) => !value)}
        className={cn(
          'flex h-5 items-center rounded-r-sm px-1 text-dim hover:bg-raised hover:text-fg',
          (open || controlMode) && 'text-fg',
          controlMode && 'bg-active',
        )}
      >
        <ChevronDown className="size-3" />
      </button>
      {open
        ? createPortal(
            <div
              ref={menu}
              role="menu"
              aria-label="控制方式"
              style={position}
              className="fixed z-[60] w-[132px] rounded-sm border border-line bg-panel p-1 shadow-lg"
            >
              {modes.map((option) => {
                const selected = option.id === mode;
                return (
                  <button
                    key={option.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={selected}
                    disabled={!connected}
                    title={option.hint}
                    onClick={() => choose(option.id)}
                    className={cn(
                      'flex h-6 w-full items-center gap-1.5 rounded-sm px-1.5 text-left text-badge disabled:cursor-not-allowed disabled:opacity-40',
                      selected ? 'text-brand' : 'text-dim hover:bg-raised hover:text-fg',
                    )}
                  >
                    <span className="flex size-3 shrink-0 items-center justify-center" aria-hidden="true">
                      {selected ? <Check className="size-3" /> : null}
                    </span>
                    {option.label}
                  </button>
                );
              })}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}