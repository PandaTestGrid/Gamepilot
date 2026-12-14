import { useEffect, useRef, useState } from 'react';
import { listExtensions, installExtension, removeExtension, enableExtension, rollbackExtension, getExtensionRegistry, installRegistryExtension, type ExtensionInfo, type RegistryExtension } from '@/lib/rpc/extensions';
import { onEngineNotification } from '@/lib/rpc/transport';
import { pickFileResult } from '@/lib/window/native-dialog';
import { messageOf } from '@/lib/errors';
import { useExtensionWorkbench } from './extension-workbench.store';
function describeInstallError(message: string): string {
  // 这两种都是「引擎进程还是旧的」：前端 HMR 不会重载 Python，必须重启引擎。
  if (/Invalid extension permissions/i.test(message)) {
    return '当前引擎进程还不认识这个扩展的权限：先点「工具 → 重启引擎」再安装';
  }
  if (/Unknown host panel view/i.test(message)) {
    return '当前引擎进程缺少这个扩展的面板视图：先点「工具 → 重启引擎」再安装';
  }
  return message;
}

function changed(): void {
  try { localStorage.setItem('gamepilot:extensions-revision', crypto.randomUUID()); } catch { /* Optional cross-window notification. */ }
  window.dispatchEvent(new Event('gamepilot:extensions-changed'));
  window.dispatchEvent(new Event('gamepilot:model-components-changed'));
}
export function useExtensionManagement() {
  const [extensions, setExtensions] = useState<ExtensionInfo[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const [source, setSource] = useState('');
  const [manual, setManual] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [removeId, setRemoveId] = useState<string | null>(null);
  const [registry, setRegistry] = useState<RegistryExtension[]>([]);
  const [registryLoading, setRegistryLoading] = useState(false);
  const [registryError, setRegistryError] = useState('');
  const subscription = useRef<Promise<() => void> | null>(null);
  const alive = useRef(false);
  const requestEpoch = useRef(0);
  const refreshRegistry = async (): Promise<void> => {
    setRegistryLoading(true);
    try {
      const result = await getExtensionRegistry();
      if (alive.current) { setRegistry(Array.isArray(result?.extensions) ? result.extensions : []); setRegistryError(''); }
    } catch (cause) {
      if (alive.current) setRegistryError(messageOf(cause));
    } finally {
      if (alive.current) setRegistryLoading(false);
    }
  };
  const refresh = async (): Promise<void> => {
    const epoch = ++requestEpoch.current;
    try { const result = await listExtensions(); if (alive.current && requestEpoch.current === epoch) setExtensions(Array.isArray(result?.extensions) ? result.extensions : []); }
    catch (cause) { if (alive.current && requestEpoch.current === epoch) setError(messageOf(cause)); }
  };
  useEffect(() => {
    let active = true;
    alive.current = true;
    const read = (): void => { void refresh(); };
    read();
    const registryTimer = window.setTimeout(() => { void refreshRegistry(); }, 0);
    window.addEventListener('gamepilot:extensions-changed', read);
    const storage = (event: StorageEvent): void => { if (event.key === 'gamepilot:extensions-revision' || event.key === null) read(); };
    window.addEventListener('storage', storage);
    const pendingSubscription = onEngineNotification(event => {
      if (!active || event.method !== 'extension.progress') return;
      const next = event.params as { state: string; stage: string; progress: number; error?: string };
      setStatus(next.state === 'ready' ? '安装完成' : next.state === 'error' ? '安装失败' : `${next.stage} · ${Math.round(next.progress)}%`);
      if (next.state === 'installing') setBusy(true);
      else {
        setBusy(false);
        if (next.state === 'error') setError(describeInstallError(next.error ?? '安装失败'));
        else { changed(); void refreshRegistry(); }
      }
    });
    subscription.current = pendingSubscription;
    void pendingSubscription.catch((cause: unknown) => { if (active) setError(messageOf(cause)); });
    return () => { active = false; alive.current = false; requestEpoch.current++; window.clearTimeout(registryTimer); window.removeEventListener('gamepilot:extensions-changed', read); window.removeEventListener('storage', storage); void pendingSubscription.then(stop => stop()).catch(() => undefined); };
  }, []);
  const choose = async (): Promise<void> => {
    setError(null);
    try {
      if (manual) { if (source.trim()) setPending(source.trim()); return; }
      const picked = await pickFileResult('安装扩展', ['zip']);
      if (picked.kind === 'picked') setPending(picked.path);
      else if (picked.kind === 'unavailable') { setManual(true); setError(picked.reason); }
    } catch (cause) { setError(messageOf(cause)); }
  };
  const installFromRegistry = async (id: string): Promise<void> => {
    setBusy(true); setError(null); setStatus('准备下载…');
    try {
      await subscription.current;
      const result = await installRegistryExtension(id);
      if (!result.accepted) throw new Error('安装未接受');
    } catch (cause) {
      setBusy(false); setError(describeInstallError(messageOf(cause)));
    }
  };
  const install = async (): Promise<void> => {
    if (!pending) return;
    setBusy(true); setError(null); setStatus('安装中…');
    try { await subscription.current; const result = await installExtension(pending); if (!result.accepted) throw new Error('安装未接受'); setPending(null); }
    catch (cause) { setBusy(false); setError(describeInstallError(messageOf(cause))); }
  };
  const rollback = async (item: ExtensionInfo): Promise<void> => {
    setBusy(true); setError(null); setStatus(`回滚到 ${item.previousVersion ?? ''}…`);
    try {
      const result = await rollbackExtension(item.id);
      useExtensionWorkbench.getState().closeExtension(item.id);
      changed();
      setStatus(`已回滚到 ${result.version}`);
    } catch (cause) { setStatus(''); setError(messageOf(cause)); } finally { setBusy(false); }
  };
  const mutate = async (item: ExtensionInfo, remove: boolean): Promise<void> => {
    setBusy(true); setError(null);
    try {
      if (remove) await removeExtension(item.id); else await enableExtension(item.id, !item.enabled);
      if (remove || item.enabled) useExtensionWorkbench.getState().closeExtension(item.id);
      setRemoveId(null); changed();
    } catch (cause) { setError(messageOf(cause)); } finally { setBusy(false); }
  };
  return { extensions, busy, error, status, source, setSource, manual, pending, setPending, removeId, setRemoveId, registry, registryLoading, registryError, refresh, refreshRegistry, choose, install, installFromRegistry, rollback, mutate };
}
