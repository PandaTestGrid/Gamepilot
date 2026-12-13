import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createVirtualDisplay, listAndroidApps, type AndroidApp } from '@/lib/rpc/android';
import { useDeviceStore } from '@/stores/device.store';

/** Inline creation in the existing screen picker, not a second window or modal. */
export function VirtualDisplayForm({ deviceId, onCreated }: {
  deviceId: string;
  onCreated: () => void;
}): ReactNode {
  const [apps, setApps] = useState<readonly AndroidApp[]>([]);
  const [packageName, setPackageName] = useState('');
  const [appsOpen, setAppsOpen] = useState(false);
  const deviceResolution = useDeviceStore((state) => state.devices.find((device) => device.id === deviceId)?.resolution);
  const nativeSize = deviceResolution && deviceResolution[0] > 0 && deviceResolution[1] > 0
    ? `${deviceResolution[0]}x${deviceResolution[1]}` : '1920x1080';
  const [sizeOverride, setSize] = useState<string | null>(null);
  const size = sizeOverride ?? nativeSize;
  const sizes = [...new Set([nativeSize, '1920x1080', '1080x1920', '1280x720'])];
  const [dpi, setDpi] = useState(240);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submitting = useRef(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    void listAndroidApps(deviceId).then((result) => {
      if (!Array.isArray(result.apps)) throw new Error('引擎未返回应用列表，请更新或重启引擎');
      if (alive) setApps(result.apps);
    }).catch((reason: unknown) => {
      if (alive) setError(`读取应用失败：${String(reason)}`);
    }).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [deviceId, attempt]);
  const appLabel = (app: AndroidApp): string => app.name ? `${app.name} · ${app.packageName}` : app.packageName;
  const selectedApp = apps.find((app) => appLabel(app) === packageName || app.packageName === packageName);
  const resolvedPackage = selectedApp?.packageName ?? packageName.trim();
  const create = async (): Promise<void> => {
    if (submitting.current || !packageName.trim()) return;
    submitting.current = true;
    setBusy(true);
    setError('');
    const [width, height] = size.split('x').map(Number);
    try {
      const result = await createVirtualDisplay({ deviceId, width: width!, height: height!, dpi, packageName: resolvedPackage });
      // Connection notifications normally populate the store before this response.
      const state = useDeviceStore.getState();
      if (!state.devices.some((device) => device.id === result.deviceId)) {
        const parent = state.devices.find((device) => device.id === deviceId);
        useDeviceStore.setState({ devices: [...state.devices, {
          id: result.deviceId, uri: result.uri, name: selectedApp?.name?.trim() || resolvedPackage,
          kind: parent?.kind ?? 'android', status: 'connected', resolution: [width!, height!], fps: 0,
        }] });
      } else {
        useDeviceStore.setState({ devices: state.devices.map((device) => device.id === result.deviceId ? { ...device, name: selectedApp?.name?.trim() || resolvedPackage } : device) });
      }
      useDeviceStore.getState().setActive(result.deviceId);
      onCreated();
    } catch (reason) {
      setError(`创建副屏失败：${String(reason)}`);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };
  const field = 'h-7 min-w-0 rounded-sm border border-line bg-canvas px-2 text-body text-fg focus-visible:outline focus-visible:outline-1 focus-visible:outline-brand disabled:opacity-40';
  return (
    <form className="flex flex-col gap-2 border-t border-line p-2" onSubmit={(event) => { event.preventDefault(); void create(); }}>
      <span className="text-badge text-dim">创建虚拟副屏</span>
      <div className="flex min-w-0 flex-col gap-1 text-badge text-dim">
        <span>应用</span>
        <input aria-label="副屏应用包名" aria-expanded={appsOpen} aria-controls="virtual-app-results" value={packageName} disabled={busy} autoComplete="off" placeholder={loading ? '正在读取应用…' : '搜索应用名或输入包名'} onFocus={() => setAppsOpen(true)} onBlur={(event) => { if (!event.currentTarget.parentElement?.contains(event.relatedTarget)) setAppsOpen(false); }} onKeyDown={(event) => { if (event.key === 'Escape') setAppsOpen(false); }} onChange={(event) => { setPackageName(event.target.value); setAppsOpen(true); }} className={field} />
        {appsOpen && !loading && <div id="virtual-app-results" className="max-h-36 overflow-y-auto rounded-sm border border-line bg-canvas p-0.5">
          {apps.filter((app) => appLabel(app).toLowerCase().includes(packageName.toLowerCase())).map((app) => (
            <button key={app.packageName} type="button" aria-label={appLabel(app)} onMouseDown={(event) => event.preventDefault()} onClick={() => { setPackageName(app.packageName); setAppsOpen(false); }} className="flex w-full min-w-0 flex-col rounded-sm px-1.5 py-1 text-left hover:bg-raised focus-visible:bg-raised focus-visible:outline-none">
              <span className="w-full truncate text-badge text-fg">{app.name || app.packageName}</span>
              {app.name && <span className="w-full truncate text-[10px] text-dim">{app.packageName}</span>}
            </button>
          ))}
        </div>}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <label className="flex min-w-0 flex-col gap-1 text-badge text-dim">分辨率
          <select aria-label="副屏分辨率" value={size} disabled={busy} onChange={(event) => setSize(event.target.value)} className={field}>
            {sizes.map((value) => <option key={value} value={value}>{value.replace('x', ' × ')}</option>)}
          </select>
        </label>
        <label className="flex min-w-0 flex-col gap-1 text-badge text-dim">DPI
          <select aria-label="副屏 DPI" value={dpi} disabled={busy} onChange={(event) => setDpi(Number(event.target.value))} className={field}>
            <option value={160}>160</option><option value={240}>240</option><option value={320}>320</option>
          </select>
        </label>
      </div>
      {error && <p role="alert" className="break-words text-badge text-failed">{error}</p>}
      <div className="flex items-center justify-end gap-2">
        {error && <button type="button" disabled={busy || loading} onClick={() => { setLoading(true); setError(''); setAttempt((value) => value + 1); }} className="text-badge text-dim hover:text-fg">刷新应用</button>}
        <button type="submit" disabled={busy || !packageName.trim()} className="h-7 rounded-sm border border-line px-2 text-badge text-brand hover:bg-raised disabled:cursor-not-allowed disabled:opacity-40">{busy ? '创建中…' : '创建并启动'}</button>
      </div>
    </form>
  );
}
