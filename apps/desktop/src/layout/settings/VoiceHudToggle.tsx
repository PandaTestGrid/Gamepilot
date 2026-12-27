/** Toggle the on-screen companion bar used while controlling a foreground desktop window. */
import { MonitorUp } from 'lucide-react';
import { type ReactNode } from 'react';

import { setVoiceHudVisible } from '@/lib/window/voice-hud';
import { useToastStore } from '@/stores/toast.store';
import { useVoiceHudStore } from '@/stores/voiceHud.store';

export function VoiceHudToggle(): ReactNode {
  const visible = useVoiceHudStore((state) => state.visible);
  const toggle = (): void => {
    void setVoiceHudVisible(!visible).catch((error: unknown) => {
      useToastStore.getState().push(error instanceof Error ? error.message : String(error), undefined, 'error');
    });
  };
  return (
    <div className="grid grid-cols-[96px_minmax(0,1fr)] items-center gap-2">
      <span className="text-badge text-dim">画面浮层</span>
      <div className="flex min-w-0 items-center gap-2">
        <button
          type="button"
          data-testid="voice-hud-toggle"
          aria-pressed={visible}
          title="在画面上显示任务、字幕与指令框（Windows / macOS 前台控制）"
          onClick={toggle}
          className={`flex h-6 shrink-0 items-center gap-1 rounded-sm border px-2 text-badge ${
            visible ? 'border-brand/50 bg-brand/10 text-brand' : 'border-line text-fg hover:bg-raised'
          }`}
        >
          <MonitorUp className="size-3.5" />
          {visible ? '隐藏浮层' : '显示浮层'}
        </button>
        <span className="truncate text-[10px] text-faint">Windows / macOS 前台控制</span>
      </div>
    </div>
  );
}
