/** Toolbar controls for annotating the current screen (Alt/Option+D toggles drawing). */
import { Eraser, PenLine } from 'lucide-react';
import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';
import { useScreenMarkupStore } from '@/stores/screenMarkup.store';

const ICON_BUTTON = 'flex size-5 shrink-0 items-center justify-center rounded-sm';

export function ScreenMarkupTools({ deviceId }: { readonly deviceId: string }): ReactNode {
  const enabled = useScreenMarkupStore((state) => state.enabled);
  const hasStrokes = useScreenMarkupStore((state) => Boolean(state.strokes[deviceId]?.length));
  const toggleEnabled = useScreenMarkupStore((state) => state.toggleEnabled);
  const clear = useScreenMarkupStore((state) => state.clear);

  return (
    <div className="flex shrink-0 items-center gap-0.5" role="group" aria-label="画面标注">
      <button
        type="button"
        data-testid="screen-markup-toggle"
        aria-label={enabled ? '关闭标注' : '标注画面'}
        aria-pressed={enabled}
        title={enabled ? '关闭标注（Alt+D）' : '标注画面（Alt+D，音视频双工中 AI 可见）'}
        onClick={toggleEnabled}
        className={cn(
          ICON_BUTTON,
          enabled ? 'bg-brand/20 text-brand' : 'text-dim hover:bg-raised hover:text-fg',
        )}
      >
        <PenLine className="size-3.5" />
      </button>
      {hasStrokes ? (
        <button
          type="button"
          data-testid="screen-markup-clear"
          aria-label="清除标注"
          title="清除标注（Esc）"
          onClick={() => clear(deviceId)}
          className={cn(ICON_BUTTON, 'text-dim hover:bg-raised hover:text-fg')}
        >
          <Eraser className="size-3.5" />
        </button>
      ) : null}
    </div>
  );
}
