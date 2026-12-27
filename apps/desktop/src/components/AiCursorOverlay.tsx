/** Desktop window visibility follows the controlling session, not the click animation. */
import { listen } from '@tauri-apps/api/event';
import { type ReactNode, useEffect, useState } from 'react';

import { AiPointer } from './AiPointer';

interface CursorState {
  readonly action: string;
  readonly seq: number;
}

export function AiCursorOverlay(): ReactNode {
  const [cursor, setCursor] = useState<CursorState | null>(null);
  useEffect(() => {
    document.documentElement.style.background = 'transparent';
    document.body.style.background = 'transparent';
    document.body.style.overflow = 'hidden';
    let disposed = false;
    const listening = listen<CursorState>('ai-cursor-state', (event) => {
      if (!disposed) setCursor(event.payload);
    });
    return () => {
      disposed = true;
      void listening.then((off) => off());
    };
  }, []);

  return (
    <div className="ai-cursor-root" data-action={cursor?.action} aria-hidden="true">
      {cursor && <AiPointer {...cursor} />}
    </div>
  );
}
