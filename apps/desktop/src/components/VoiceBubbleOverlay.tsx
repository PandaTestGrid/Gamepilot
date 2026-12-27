/** Left-side live dialogue bubble: shows the latest user utterance or assistant reply. */
import { AudioLines, Sparkles } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';

import {
  VOICE_HUD_CHANNEL,
  isVoiceHudMessage,
  type VoiceHudBubble,
  type VoiceHudMessage,
} from '@/lib/voice/hud-state';

export function VoiceBubbleOverlay(): ReactNode {
  const [bubble, setBubble] = useState<VoiceHudBubble | null>(null);
  const channel = useRef<BroadcastChannel | null>(null);

  useEffect(() => {
    document.documentElement.style.background = 'transparent';
    document.body.style.background = 'transparent';
    document.body.style.overflow = 'hidden';
    const current = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(VOICE_HUD_CHANNEL);
    channel.current = current;
    if (!current) return undefined;
    const receive = (event: MessageEvent<unknown>): void => {
      const message = event.data;
      if (!isVoiceHudMessage(message) || message.kind !== 'state') return;
      setBubble(message.snapshot.bubble);
    };
    current.addEventListener('message', receive);
    current.postMessage({ kind: 'request' } satisfies VoiceHudMessage);
    return () => {
      current.removeEventListener('message', receive);
      current.close();
      channel.current = null;
    };
  }, []);

  if (!bubble) return null;
  const speaker = bubble.role === 'user' ? '我' : '助手';
  return (
    <div className="pointer-events-none fixed inset-0 flex items-center select-none" data-testid="voice-bubble-root">
      <div
        data-testid="voice-bubble"
        data-role={bubble.role}
        role="status"
        aria-live="polite"
        aria-label={`实时对话，${speaker}：${bubble.text}`}
        title={`${speaker}：${bubble.text}`}
        className="inline-flex h-8 min-w-0 max-w-full items-center gap-1.5 overflow-hidden rounded-full border border-line bg-panel pl-1.5 pr-2.5 text-fg"
      >
        <span
          className={`grid size-[18px] shrink-0 place-items-center rounded-full border bg-canvas text-brand ${
            bubble.role === 'user' ? 'border-brand/40' : 'border-line'
          }`}
        >
          {bubble.role === 'user' ? <AudioLines className="size-2.5" /> : <Sparkles className="size-2.5" />}
        </span>
        <span className="min-w-0 truncate text-[11px] font-medium leading-none tracking-wide">{bubble.text}</span>
      </div>
    </div>
  );
}
