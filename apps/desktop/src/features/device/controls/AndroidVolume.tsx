import { Volume1, Volume2 } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { deviceKey } from '@/lib/rpc/devices';
import { useSessionStore } from '@/stores/session.store';
import { AndroidActionButton } from './AndroidActionButton';

export function AndroidVolume({ deviceId }: { deviceId: string }): ReactNode {
  const ready = useSessionStore((state) => Boolean(state.ready[deviceId]));
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  const adjust = async (key: 'volume_up' | 'volume_down'): Promise<void> => {
    if (!ready || locked.current) return;
    locked.current = true;
    setBusy(true);
    try {
      await deviceKey(deviceId, key);
    } catch (error) {
      useSessionStore.setState({ error: `调整手机音量失败：${String(error)}` });
    } finally {
      locked.current = false;
      setBusy(false);
    }
  };
  return <>
    <AndroidActionButton menu label="增大音量" disabled={!ready || busy} onClick={() => void adjust('volume_up')}><Volume2 className="size-3" /></AndroidActionButton>
    <AndroidActionButton menu label="减小音量" disabled={!ready || busy} onClick={() => void adjust('volume_down')}><Volume1 className="size-3" /></AndroidActionButton>
  </>;
}
