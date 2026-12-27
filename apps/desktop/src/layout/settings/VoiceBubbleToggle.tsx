/** Toggle the draggable live dialogue bubble shown over the foreground window. */
import { MessageCircle } from 'lucide-react';
import { type ReactNode } from 'react';

import { useVoiceHudStore } from '@/stores/voiceHud.store';

export function VoiceBubbleToggle(): ReactNode {
  const enabled = useVoiceHudStore((state) => state.bubbleEnabled);
  const setBubbleEnabled = useVoiceHudStore((state) => state.setBubbleEnabled);
  return (
    <div className="grid grid-cols-[96px_minmax(0,1fr)] items-center gap-2">
      <span className="text-badge text-dim">对话气泡</span>
      <div className="flex min-w-0 items-center gap-2">
        <button
          type="button"
          data-testid="voice-bubble-toggle"
          aria-pressed={enabled}
          title="显示或隐藏可拖动的实时对话气泡"
          onClick={() => setBubbleEnabled(!enabled)}
          className={`flex h-6 shrink-0 items-center gap-1 rounded-sm border px-2 text-badge ${
            enabled ? 'border-brand/50 bg-brand/10 text-brand' : 'border-line text-fg hover:bg-raised'
          }`}
        >
          <MessageCircle className="size-3.5" />
          {enabled ? '隐藏气泡' : '显示气泡'}
        </button>
      </div>
    </div>
  );
}
