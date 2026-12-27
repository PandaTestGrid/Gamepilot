/** Keep the main window's duplex stream and a detached screen window on the same annotations. */
import { useScreenMarkupStore } from '@/stores/screenMarkup.store';

interface MarkupMessage {
  readonly enabled: boolean;
  readonly strokes: Readonly<Record<string, readonly { readonly id: string; readonly points: readonly (readonly [number, number])[] }[]>>;
}

export function startScreenMarkupSync(): () => void {
  if (typeof BroadcastChannel === 'undefined') return () => undefined;
  const channel = new BroadcastChannel('gamepilot:screen-markup');
  let applying = false;
  const publish = (): void => {
    if (applying) return;
    const { enabled, strokes } = useScreenMarkupStore.getState();
    channel.postMessage({ enabled, strokes } satisfies MarkupMessage);
  };
  channel.onmessage = ({ data }: MessageEvent<MarkupMessage | 'request'>) => {
    if (data === 'request') {
      const { enabled, strokes } = useScreenMarkupStore.getState();
      channel.postMessage({ enabled, strokes } satisfies MarkupMessage);
      return;
    }
    if (!data || typeof data !== 'object' || typeof data.enabled !== 'boolean') return;
    applying = true;
    useScreenMarkupStore.setState({ enabled: data.enabled, strokes: data.strokes });
    applying = false;
  };
  const unsubscribe = useScreenMarkupStore.subscribe(publish);
  channel.postMessage('request');
  return () => {
    unsubscribe();
    channel.close();
  };
}
