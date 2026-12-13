import { Check, Fingerprint } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { getAndroidShowTouches, setAndroidShowTouches } from '@/lib/rpc/android';
import { useSessionStore } from '@/stores/session.store';

export function AndroidShowTouches({ deviceId, open }: { deviceId: string; open: boolean }): ReactNode {
  const ready = useSessionStore((state) => Boolean(state.ready[deviceId]));
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const epoch = useRef(0);
  useEffect(() => {
    if (!open || !ready) return;
    let alive = true;
    const request = ++epoch.current;
    void getAndroidShowTouches(deviceId).then((result) => {
      if (alive && request === epoch.current) {
        if (typeof result.enabled !== 'boolean') throw new Error('引擎未返回触点状态');
        setEnabled(result.enabled);
      }
    }).catch((error: unknown) => {
      if (alive && request === epoch.current) {
        setEnabled(null);
        useSessionStore.setState({ error: `读取触点状态失败：${String(error)}` });
      }
    });
    return () => { alive = false; };
  }, [deviceId, open, ready]);
  const toggle = async (): Promise<void> => {
    if (lock.current || enabled === null || !ready) return;
    lock.current = true;
    setBusy(true);
    ++epoch.current;
    try {
      const result = await setAndroidShowTouches(deviceId, !enabled);
      if (typeof result.enabled !== 'boolean') throw new Error('引擎未返回触点状态');
      setEnabled(result.enabled);
    } catch (error) {
      useSessionStore.setState({ error: `设置显示触点失败：${String(error)}` });
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  return <button type="button" role="menuitemcheckbox" aria-checked={enabled ?? false} disabled={!ready || enabled === null || busy}
    title="显示手指在手机实体屏上的触点，不包含电脑鼠标注入" onClick={() => void toggle()} className="flex min-h-8 w-full items-center gap-2 px-3 text-left text-body text-fg hover:bg-raised focus-visible:outline focus-visible:outline-1 focus-visible:outline-brand disabled:opacity-40">
    <Fingerprint className="size-3" /><span className="flex-1">显示触点</span>{enabled && <Check className="size-3" />}
  </button>;
}
