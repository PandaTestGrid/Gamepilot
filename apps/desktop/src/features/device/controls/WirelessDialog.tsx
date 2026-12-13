/**
 * 无线连接（Android）：mDNS 发现的无线调试设备 + 手动 IP + 「USB 转无线」。
 *
 * 参照 PerfDog：Android 设备的连接方式分 USB / WiFi；Android 11+ 的「无线调试」
 * 用手机上的 6 位配对码配对，配对后设备会通过 mDNS 广播连接端口，这里直接列出。
 * 配对码输入框留在配对那一行，不另做引导页。
 */
import { RefreshCw, Wifi, X } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';

import {
  connectWirelessDevice,
  enableWireless,
  pairWirelessDevice,
  scanWirelessServices,
  type WirelessService,
} from '@/lib/rpc';
import { cn } from '@/lib/utils';
import { useDeviceStore } from '@/stores/device.store';
import type { DeviceRuntime } from '@/types';

function serialOf(device: DeviceRuntime): string | null {
  const query = device.uri.split('?')[1];
  return query ? new URLSearchParams(query).get('serial') : null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface Notice {
  readonly tone: 'ok' | 'error';
  readonly text: string;
}

export function WirelessDialog({ onClose }: { readonly onClose: () => void }): ReactNode {
  const devices = useDeviceStore((state) => state.devices);
  const [services, setServices] = useState<readonly WirelessService[]>([]);
  const [scanning, setScanning] = useState(false);
  const [supported, setSupported] = useState(true);
  const [scanError, setScanError] = useState<string | null>(null);
  const [manual, setManual] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [pairTarget, setPairTarget] = useState<string | null>(null);
  const [pairCode, setPairCode] = useState('');
  const [enabling, setEnabling] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  const usbDevices = useMemo(
    () =>
      devices
        .filter((device) => {
          if (device.kind !== 'android' && device.kind !== 'emulator') return false;
          if (device.id.includes(':virtual:')) return false;
          const serial = serialOf(device);
          return Boolean(serial && !serial.includes(':'));
        })
        .map((device) => ({ device, serial: serialOf(device) as string })),
    [devices],
  );

  const load = useCallback(async (): Promise<void> => {
    setScanning(true);
    setScanError(null);
    try {
      const result = await scanWirelessServices();
      setServices(result.services);
      setSupported(result.supported);
      if (result.error) setScanError(result.error);
    } catch (error) {
      setServices([]);
      setScanError(errorMessage(error));
    } finally {
      setScanning(false);
    }
  }, []);

  useEffect(() => {
    // 放到宏任务里：effect 体里直接 setState 会触发级联渲染（react-hooks/set-state-in-effect）
    const timer = window.setTimeout(() => {
      void load();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const connect = useCallback(async (address: string): Promise<boolean> => {
    setBusy(address);
    setNotice(null);
    try {
      const result = await connectWirelessDevice(address);
      if (!result.ok) {
        setNotice({ tone: 'error', text: result.message || '连接失败' });
        return false;
      }
      setNotice({ tone: 'ok', text: `已连接 ${result.address ?? address}` });
      await useDeviceStore.getState().scan();
      return true;
    } catch (error) {
      setNotice({ tone: 'error', text: errorMessage(error) });
      return false;
    } finally {
      setBusy(null);
    }
  }, []);

  const confirmPair = useCallback(async (): Promise<void> => {
    if (!pairTarget) return;
    setBusy(pairTarget);
    setNotice(null);
    try {
      const result = await pairWirelessDevice(pairTarget, pairCode);
      if (!result.ok) {
        setNotice({ tone: 'error', text: result.message || '配对失败' });
        return;
      }
      setPairTarget(null);
      setPairCode('');
      const next = await scanWirelessServices();
      setServices(next.services);
      const host = pairTarget.slice(0, pairTarget.lastIndexOf(':'));
      const target = next.services.find(
        (service) => service.connect && service.address.startsWith(`${host}:`),
      );
      if (!target) {
        setNotice({ tone: 'ok', text: '配对成功；等连接端口出现后刷新' });
        return;
      }
      await connect(target.address);
    } catch (error) {
      setNotice({ tone: 'error', text: errorMessage(error) });
    } finally {
      setBusy(null);
    }
  }, [connect, pairCode, pairTarget]);

  const enable = useCallback(async (serial: string): Promise<void> => {
    setEnabling(serial);
    setNotice(null);
    try {
      const result = await enableWireless(serial);
      if (!result.ok) {
        setNotice({ tone: 'error', text: result.message || '切换无线失败' });
        return;
      }
      setNotice({ tone: 'ok', text: `已切换到无线 ${result.address}，可以拔掉 USB` });
      await useDeviceStore.getState().scan();
    } catch (error) {
      setNotice({ tone: 'error', text: errorMessage(error) });
    } finally {
      setEnabling(null);
    }
  }, []);

  const connectable = services.filter((service) => service.connect);
  const pairable = services.filter((service) => service.pairing);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onClick={onClose}
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="无线连接"
        data-testid="wireless-dialog"
        onClick={(event) => event.stopPropagation()}
        className="flex max-h-[76vh] w-[440px] flex-col rounded-sm border border-line bg-panel"
      >
        <div className="flex h-8 shrink-0 items-center gap-2 border-b border-line px-2">
          <Wifi className="size-3.5 text-brand" />
          <span className="text-panelhead font-medium">无线连接</span>
          <div className="flex-1" />
          <button
            type="button"
            aria-label="刷新无线设备"
            title="重新扫描 mDNS"
            onClick={() => void load()}
            className="flex size-6 items-center justify-center rounded-sm text-dim hover:bg-raised hover:text-fg"
          >
            <RefreshCw className={cn('size-3.5', scanning && 'animate-spin')} />
          </button>
          <button
            type="button"
            aria-label="关闭无线连接"
            onClick={onClose}
            className="flex size-6 items-center justify-center rounded-sm text-dim hover:bg-raised hover:text-fg"
          >
            <X className="size-3.5" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-auto py-1">
          <p className="px-2 py-1 text-[10px] tracking-wide text-faint">无线调试</p>
          {connectable.map((service) => (
            <div key={service.address} className="flex h-7 items-center gap-2 px-2">
              <span className="min-w-0 flex-1 truncate text-badge text-fg" title={service.name}>
                {service.address}
              </span>
              <button
                type="button"
                aria-label={`连接 ${service.address}`}
                disabled={busy !== null}
                onClick={() => void connect(service.address)}
                className="shrink-0 text-badge text-brand hover:text-fg disabled:opacity-50"
              >
                {busy === service.address ? '连接中…' : '连接'}
              </button>
            </div>
          ))}
          {pairable.map((service) => (
            <div key={service.address} className="px-2">
              <div className="flex h-7 items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-badge text-fg" title={service.name}>
                  {service.address}
                </span>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => {
                    setPairTarget(pairTarget === service.address ? null : service.address);
                    setPairCode('');
                    setNotice(null);
                  }}
                  className="shrink-0 text-badge text-brand hover:text-fg disabled:opacity-50"
                >
                  {pairTarget === service.address ? '取消配对' : '配对'}
                </button>
              </div>
              {pairTarget === service.address ? (
                <div className="flex items-center gap-1 pb-1">
                  <input
                    autoFocus
                    value={pairCode}
                    onChange={(event) => setPairCode(event.target.value)}
                    inputMode="numeric"
                    maxLength={8}
                    placeholder="手机上的配对码"
                    className="h-6 min-w-0 flex-1 rounded-sm border border-line bg-canvas px-1.5 text-badge text-fg placeholder:text-faint focus:border-brand focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={!pairCode.trim() || busy !== null}
                    onClick={() => void confirmPair()}
                    className="shrink-0 text-badge text-brand hover:text-fg disabled:opacity-50"
                  >
                    确定
                  </button>
                </div>
              ) : null}
            </div>
          ))}
          {!scanning && connectable.length === 0 && pairable.length === 0 ? (
            <p className="px-2 py-1 text-badge text-faint">
              {supported ? '未发现无线调试设备' : '当前 adb 不支持 mDNS 发现，只能手动输地址'}
            </p>
          ) : null}
          {scanError ? <p className="px-2 py-1 text-badge text-failed">{scanError}</p> : null}

          <p className="mt-1 border-t border-line px-2 pt-2 pb-1 text-[10px] tracking-wide text-faint">
            手动连接
          </p>
          <div className="flex items-center gap-1 px-2">
            <input
              value={manual}
              onChange={(event) => setManual(event.target.value)}
              placeholder="IP:端口（默认 5555）"
              className="h-6 min-w-0 flex-1 rounded-sm border border-line bg-canvas px-1.5 text-badge text-fg placeholder:text-faint focus:border-brand focus:outline-none"
            />
            <button
              type="button"
              disabled={!manual.trim() || busy !== null}
              onClick={() => void connect(manual)}
              className="shrink-0 text-badge text-brand hover:text-fg disabled:opacity-50"
            >
              连接
            </button>
          </div>

          {usbDevices.length > 0 ? (
            <>
              <p className="mt-1 border-t border-line px-2 pt-2 pb-1 text-[10px] tracking-wide text-faint">
                USB 转无线
              </p>
              {usbDevices.map(({ device, serial }) => (
                <div key={device.id} className="flex h-7 items-center gap-2 px-2">
                  <span className="min-w-0 flex-1 truncate text-badge text-fg">{device.name}</span>
                  <button
                    type="button"
                    disabled={enabling !== null || busy !== null}
                    onClick={() => void enable(serial)}
                    className="shrink-0 text-badge text-brand hover:text-fg disabled:opacity-50"
                  >
                    {enabling === serial ? '切换中…' : '转无线'}
                  </button>
                </div>
              ))}
            </>
          ) : null}
        </div>

        {notice ? (
          <p
            data-testid="wireless-notice"
            className={cn(
              'shrink-0 border-t border-line px-2 py-1.5 text-badge',
              notice.tone === 'ok' ? 'text-brand' : 'text-failed',
            )}
          >
            {notice.text}
          </p>
        ) : null}
      </div>
    </div>
  );
}
