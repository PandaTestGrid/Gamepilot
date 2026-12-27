import { EllipsisVertical } from 'lucide-react';
import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useDismissOnOutside } from '@/lib/hooks/use-dismiss-on-outside';
import type { DeviceKind } from '@/types';
import { AndroidApkInstall } from './AndroidApkInstall';
import { AndroidScreenPower } from './AndroidScreenPower';
import { AndroidShowTouches } from './AndroidShowTouches';
import { AndroidVolume } from './AndroidVolume';
import { AndroidLaunchMenu } from './AndroidLaunchMenu';

/**
 * 「更多」：窄面板放不下的画面工具和 Android 设备功能共用这一个 ⋮ 菜单。
 * 不要再为放不下的按钮另造一个溢出菜单（用户反馈会出现两条菜单栏）。
 * Keep mounted for native APK drops.
 */
export function AndroidMoreMenu({ deviceId, deviceName, kind, extra, addDisplay }: {
  deviceId?: string; deviceName?: string; kind?: DeviceKind; extra?: ReactNode;
  /** 额外菜单项（如 Android 的「添加屏幕」）；参数 close 用于点开后收起本菜单、把位置让给子弹层 */
  addDisplay?: (close: () => void) => ReactNode;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ top: 0, left: 0 });
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const id = useId();
  useDismissOnOutside(open, () => setOpen(false), [trigger, popup], {
    onResize: true,
    restoreFocus: () => trigger.current?.focus(),
    // 菜单里嵌着 portal 到 body 的子菜单（映射设置、分列等），点它们不能把父菜单关掉
    ignore: '[role="menu"], [role="dialog"], [aria-label="可添加的模拟器屏幕"]',
  });
  const androidDevice = (kind === 'android' || kind === 'emulator') && deviceId
    ? { id: deviceId, name: deviceName ?? '', kind }
    : null;
  if (!androidDevice && !extra && !addDisplay) return null;
  const toggle = (): void => {
    const rect = trigger.current?.getBoundingClientRect();
    if (!open && rect) {
      setPosition({ top: Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - 240)), left: Math.max(8, Math.min(rect.right - 224, window.innerWidth - 232)) });
    }
    setOpen(!open);
  };
  const navigate = (event: KeyboardEvent<HTMLDivElement>): void => {
    if ((event.target as HTMLElement).closest('input, select, textarea, form')) return;
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const items = Array.from(popup.current?.querySelectorAll<HTMLButtonElement>(':is([role="menuitem"], [role="menuitemcheckbox"]):not(:disabled)') ?? []);
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  };
  return <>
    <button ref={trigger} type="button" aria-label="更多画面工具" title="更多画面工具" aria-haspopup="menu" aria-expanded={open} aria-controls={id}
      onClick={toggle} onKeyDown={(event) => { if (event.key === 'ArrowDown') { event.preventDefault(); if (!open) toggle(); requestAnimationFrame(() => popup.current?.querySelector<HTMLButtonElement>(':is([role="menuitem"], [role="menuitemcheckbox"]):not(:disabled)')?.focus()); } }}
      className="flex size-[22px] shrink-0 items-center justify-center rounded-sm text-dim hover:bg-raised hover:text-fg focus-visible:outline focus-visible:outline-1 focus-visible:outline-brand">
      <EllipsisVertical className="size-3" />
    </button>
    {createPortal(<div ref={popup} id={id} role="menu" aria-label="更多画面工具" hidden={!open} onKeyDown={navigate}
      style={{ top: position.top, left: position.left }} className={`fixed z-50 max-h-[calc(100vh-16px)] overflow-auto rounded-sm border border-line bg-panel py-1 ${extra ? 'w-64' : 'w-56'}`}>
      {extra ? <div role="group" aria-label="未展示的画面工具" className="flex flex-wrap items-center gap-1 px-1.5 py-1.5">{extra}</div> : null}
      {extra && androidDevice ? <div role="separator" className="my-1 border-t border-line" /> : null}
      {androidDevice && (<>
        <AndroidLaunchMenu key={`launch-${androidDevice.id}-${open}`} deviceId={androidDevice.id} menuOpen={open} onStarted={() => setOpen(false)} />
        <AndroidApkInstall deviceId={androidDevice.id} deviceName={androidDevice.name} kind={androidDevice.kind} menu />
        <div role="separator" className="my-1 border-t border-line" />
        <AndroidVolume key={`volume-${androidDevice.id}`} deviceId={androidDevice.id} />
        <AndroidShowTouches key={`touches-${androidDevice.id}`} deviceId={androidDevice.id} open={open} />
        {addDisplay ? addDisplay(() => setOpen(false)) : null}
        <AndroidScreenPower key={androidDevice.id} deviceId={androidDevice.id} kind={androidDevice.kind} menu />
      </>)}
    </div>, document.body)}
  </>;
}
