/** 模拟器内的标签页是 Android 显示器，不是多个 Windows 窗口。 */
import { Plus, RefreshCw, X } from 'lucide-react';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { VirtualDisplayForm } from './VirtualDisplayForm';
import { statusTone } from '@/lib/device/device-kinds';
import { useVirtualDisplayNames } from './use-virtual-display-names';
import { androidAddress, emulatorDisplaysFor } from '@/lib/device/emulator-displays';
import { StatusDot } from '@/layout/shell/PanelShell';
import { useDismissOnOutside } from '@/lib/hooks/use-dismiss-on-outside';
import { cn } from '@/lib/utils';
import { activeDevice, useDeviceStore } from '@/stores/device.store';
import { useSessionStore } from '@/stores/session.store';

export function EmulatorDisplayTabs({ addOnly = false, onOpen }: { readonly addOnly?: boolean; /** addOnly 时：点了「添加屏幕」后通知外层（例如收起更多菜单） */ readonly onOpen?: () => void } = {}): ReactNode {
  const devices = useDeviceStore((state) => state.devices);
  const activeId = useDeviceStore((state) => state.activeId);
  const setActive = useDeviceStore((state) => state.setActive);
  const scan = useDeviceStore((state) => state.scan);
  const scanState = useDeviceStore((state) => state.scanState);
  const scanError = useDeviceStore((state) => state.scanError);
  const connect = useSessionStore((state) => state.connect);
  const disconnect = useSessionStore((state) => state.disconnect);
  const ready = useSessionStore((state) => state.ready);
  const current = activeDevice(devices, activeId);
  const displays = emulatorDisplaysFor(devices, current);
  // 创建属于 adb 设备而非当前屏幕；优先复用主屏会话，切到未就绪副屏也不丢入口。
  const creationSource = displays.find(({ id, device }) => id === 0 && !new URL(device.uri).searchParams.has('virtual') && ready[device.id])?.device
    ?? displays.find(({ device }) => ready[device.id])?.device;
  const virtualIds = displays.filter(({ device }) => new URL(device.uri).searchParams.has('virtual')).map(({ device }) => device.id).join('|');
  useVirtualDisplayNames(virtualIds ? creationSource?.id : undefined, current ? androidAddress(current.uri)?.serial : undefined, virtualIds);
  const tabs = displays.filter(
    ({ id, device }) =>
      id === 0 || device.status === 'connected' || device.status === 'connecting' || ready[device.id],
  );
  const available = displays.filter(
    ({ id, device }) =>
      id !== 0 && device.status !== 'connected' && device.status !== 'connecting' && !ready[device.id],
  );
  const [adding, setAdding] = useState(false);
  const [menuPosition, setMenuPosition] = useState({ top: 0, left: 0 });
  const addButton = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();

  // 「添加屏幕」弹层：点别处 / Esc（还要把焦点还给触发按钮）/ 窗口 resize 时收起
  useDismissOnOutside(adding, () => setAdding(false), [addButton, menu], {
    onResize: true,
    restoreFocus: () => addButton.current?.focus(),
  });

  // 展开后把焦点移进菜单第一项（键盘操作直接可用）
  useEffect(() => {
    if (!adding) {
      return;
    }
    menu.current?.querySelector<HTMLButtonElement>('button')?.focus();
  }, [adding]);

  const toggleAdd = (): void => {
    if (!adding && addButton.current) {
      // MuMu 打开/关闭应用会改变可用标签页；每次展开都刷新，不展示旧的空槽列表。
      void scan();
      const rect = addButton.current.getBoundingClientRect();
      const width = 288;
      const height = Math.min(320, window.innerHeight - 16);
      setMenuPosition({
        top:
          rect.bottom + height + 4 <= window.innerHeight
            ? rect.bottom + 4
            : Math.max(8, rect.top - height - 4),
        left: Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8)),
      });
    }
    if (!adding) onOpen?.();
    setAdding((open) => !open);
  };

  if (displays.length === 0) {
    return null;
  }

  const addMenu = (
    <>
      <button
        ref={addButton}
        type="button"
        role={addOnly ? 'menuitem' : undefined}
        aria-label="添加屏幕"
        aria-expanded={adding}
        aria-controls={adding ? menuId : undefined}
        title="添加已有屏幕或创建虚拟副屏"
        onClick={toggleAdd}
        className={
          addOnly
            ? 'flex min-h-8 w-full items-center gap-2 px-3 text-left text-body text-fg hover:bg-raised focus-visible:outline focus-visible:outline-1 focus-visible:outline-brand'
            : 'flex h-5 shrink-0 items-center gap-1 rounded-sm px-1.5 text-badge text-brand hover:bg-raised focus-visible:outline focus-visible:outline-1 focus-visible:outline-brand'
        }
      >
        <Plus aria-hidden="true" className="size-3" /><span className={addOnly ? undefined : 'hidden @min-[280px]/displays:inline'}>添加屏幕</span>
      </button>
      {adding &&
        createPortal(
          <div
            ref={menu}
            id={menuId}
            role="group"
            aria-label="可添加的模拟器屏幕"
            className="fixed z-50 max-h-[calc(100vh-16px)] w-72 overflow-auto rounded-sm border border-line bg-panel"
            style={menuPosition}
          >
            <div className="flex h-7 items-center gap-2 border-b border-line px-2 text-badge text-dim">
              <span className="flex-1">可添加的屏幕</span>
              <button
                type="button"
                onClick={() => void scan()}
                disabled={scanState === 'scanning'}
                className="flex items-center gap-1 text-brand hover:underline focus-visible:outline focus-visible:outline-1 focus-visible:outline-brand disabled:opacity-40"
              >
                <RefreshCw
                  aria-hidden="true"
                  className={cn('size-3', scanState === 'scanning' && 'animate-spin')}
                />
                {scanState === 'scanning' ? '扫描中…' : '刷新列表'}
              </button>
            </div>
            {scanError && <p className="px-2 py-1.5 text-badge text-failed">扫描失败：{scanError}</p>}
            <div className="max-h-60 overflow-auto py-1">
              {available.length === 0 ? null : (
                available.map(({ id, device, app }) => (
                  <button
                    key={device.id}
                    type="button"
                    aria-label={`添加屏${id}${app ? ` · ${app}` : ''}`}
                    title={device.error ?? device.name}
                    onClick={() => {
                      setAdding(false);
                      void connect(device.id, device.uri);
                    }}
                    className="flex min-h-7 w-full items-center gap-2 px-2 text-left text-body text-fg hover:bg-raised focus-visible:outline focus-visible:outline-1 focus-visible:outline-brand"
                  >
                    <StatusDot tone={statusTone(device.status)} />
                    <span className="shrink-0">屏{id}</span>
                    <span className="min-w-0 flex-1 truncate text-badge text-dim">{app ?? device.name}</span>
                    <span className="shrink-0 text-badge text-brand">
                      {device.status === 'failed' ? '重试' : '添加'}
                    </span>
                  </button>
                ))
              )}
            </div>
            {creationSource && <VirtualDisplayForm key={creationSource.id} deviceId={creationSource.id} onCreated={() => setAdding(false)} />}
          </div>,
          document.body,
        )}
    </>
  );

  if (addOnly) {
    return addMenu;
  }

  return (
    <div
      data-testid="emulator-display-tabs"
      role="group"
      aria-label={current?.kind === 'emulator' ? '模拟器窗口切换' : 'Android 屏幕切换'}
      className="@container/displays flex h-7 min-w-0 shrink-0 items-center gap-1.5 border-b border-line bg-panel px-2"
    >
      <span className="hidden shrink-0 text-badge text-dim @min-[280px]/displays:inline">{current?.kind === 'emulator' ? '模拟器窗口' : '屏幕'}</span>
      <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {tabs.map(({ id, device, app }) => {
          const selected = device.id === activeId;
          const virtual = Boolean(new URL(device.uri).searchParams.get('virtual'));
          const label = virtual ? device.name || new URL(device.uri).searchParams.get('start_app') || '虚拟屏' : id === 0 ? '主屏' : `屏${id}`;
          const connecting = device.status === 'connecting';
          const connected = device.status === 'connected';
          return (
            <div key={device.id} className="flex shrink-0 items-center">
              <button
                type="button"
                aria-current={selected ? 'true' : undefined}
                aria-label={`${label}${app ? ` · ${app}` : ''}${selected ? '，当前窗口' : ''}`}
                title={`${device.name}\n${connected ? '点此切换画面与控制' : connecting ? '正在连接…' : device.status === 'failed' ? '点此重试' : '点此连接主屏'}${device.error ? `\n${device.error}` : ''}`}
                disabled={connecting}
                onClick={() => {
                  if (connected) setActive(device.id);
                  else void connect(device.id, device.uri);
                }}
                className={cn(
                  'flex h-5 max-w-48 items-center gap-1.5 rounded-sm pr-1 pl-2 text-body whitespace-nowrap focus-visible:outline focus-visible:outline-1 focus-visible:outline-brand disabled:cursor-wait',
                  selected ? 'bg-active text-fg' : 'text-dim hover:bg-raised hover:text-fg',
                )}
              >
                <StatusDot tone={statusTone(device.status)} />
                <span className="shrink-0">{label}</span>
                {app && <span className="min-w-0 truncate text-badge text-dim">{app}</span>}
                {!connected && (
                  <span className="shrink-0 text-badge text-dim">
                    {connecting ? '连接中…' : device.status === 'failed' ? '重试' : '连接'}
                  </span>
                )}
              </button>
              {(virtual || (id !== 0 && (connected || ready[device.id]))) && (
                <button
                  type="button"
                  aria-label={virtual ? `关闭${device.name}` : `断开屏${id}`}
                  title={virtual ? '关闭虚拟屏及屏内应用' : `断开屏${id}（不会关闭模拟器里的应用）`}
                  onClick={() => void disconnect(device.id)}
                  className="flex size-5 items-center justify-center text-faint hover:bg-raised hover:text-failed focus-visible:outline focus-visible:outline-1 focus-visible:outline-brand"
                >
                  <X aria-hidden="true" className="size-3" />
                </button>
              )}
            </div>
          );
        })}
      </div>
      {addMenu}
    </div>
  );
}
