/** Standalone screens mirror the main window. Only the main window drives the native pointer. */
import { hideAiCursor, useAiCursor } from './ai-cursor';

type CursorState = ReturnType<typeof useAiCursor.getState>;

export function startAiCursorSync(standalone: boolean): () => void {
  const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('gamepilot:ai-cursor');
  if (standalone) {
    if (channel) {
      channel.onmessage = ({ data }: MessageEvent<CursorState | 'request'>) => {
        if (data !== 'request') useAiCursor.setState({ cursor: data.cursor });
      };
      channel.postMessage('request');
    }
    return () => channel?.close();
  }

  const publish = () => channel?.postMessage(useAiCursor.getState());
  if (channel) {
    channel.onmessage = ({ data }: MessageEvent<unknown>) => {
      if (data === 'request') publish();
    };
    publish();
  }
  const unsubscribe = useAiCursor.subscribe(publish);
  const onPageHide = () => {
    if (useAiCursor.getState().cursor) hideAiCursor();
  };
  window.addEventListener('pagehide', onPageHide);
  return () => {
    window.removeEventListener('pagehide', onPageHide);
    unsubscribe();
    channel?.close();
  };
}
