import type { ReactNode } from 'react';
import { Minus, Plus, Maximize } from 'lucide-react';

import { VIEWPORT_TOOL_BUTTON, VIEWPORT_TOOL_GROUP } from '@/layout/shell/viewport-tool-style';
import { cn } from '@/lib/utils';

import { IMAGE_ICON_BUTTON } from '../image/ImageActionToolbar';

export type ImageViewAction = 'in' | 'out' | 'fit' | 'actual';
export interface ImageViewCommand { readonly id: number; readonly type: ImageViewAction; }

interface ImageViewToolbarProps {
  readonly onAction: (type: ImageViewAction) => void;
  readonly percent: number;
  readonly compact?: boolean;
  /** Opt-in bubble chrome for viewport overlays; default and compact rows stay unchanged. */
  readonly floating?: boolean;
}

export function ImageViewToolbar({ onAction, percent, compact = false, floating = false }: ImageViewToolbarProps): ReactNode {
  const button = floating ? VIEWPORT_TOOL_BUTTON : IMAGE_ICON_BUTTON;
  return (
    <div
      aria-label="图像查看"
      className={cn(
        'flex shrink-0 items-center gap-0.5 text-badge text-dim',
        floating ? VIEWPORT_TOOL_GROUP : ['h-8 bg-panel', !compact && 'border-t border-line px-2'],
      )}
    >
      <button className={button} title="缩小地图" aria-label="缩小地图" onClick={() => onAction('out')}><Minus className="size-3.5" /></button>
      <span className={cn('text-center tabular-nums', floating ? 'w-10' : 'w-12')}>{percent}%</span>
      <button className={button} title="放大地图" aria-label="放大地图" onClick={() => onAction('in')}><Plus className="size-3.5" /></button>
      <button className={button} title="适应窗口" aria-label="适应窗口" onClick={() => onAction('fit')}><Maximize className="size-3.5" /></button>
      <button className={`${button} tabular-nums`} title="原始尺寸（1:1）" aria-label="1:1" onClick={() => onAction('actual')}>1:1</button>
    </div>
  );
}
