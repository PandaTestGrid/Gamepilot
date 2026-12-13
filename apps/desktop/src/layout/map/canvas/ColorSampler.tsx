/**
 * 取色器读数面板（右栏）：显示上一次取到的原图像素颜色与灰度，可直接设为二值化阈值。
 *
 * 取色工具本身在左栏工具条；取的是原图像素（`nav.map.pixel`），不受处理参数影响。
 */
import { type ReactNode } from 'react';

import { type NavPixel } from '@/lib/rpc';

interface ColorSamplerProps {
  readonly pixel: NavPixel | null;
  readonly onApplyThreshold: (gray: number) => void;
}

export function ColorSampler({ pixel, onApplyThreshold }: ColorSamplerProps): ReactNode {
  return (
    <section aria-label="取色器" data-testid="navigation-colorsampler" className="flex shrink-0 flex-col">

      {pixel ? (
        <>
          <div className="flex h-8 items-center gap-2 px-2">
            <span
              aria-hidden="true"
              className="size-4 shrink-0 rounded-sm border border-line"
              style={{ backgroundColor: pixel.hex }}
            />
            <span className="min-w-0 flex-1 truncate font-mono text-badge uppercase text-fg">{pixel.hex}</span>
            <span className="shrink-0 tabular-nums text-badge text-dim">{pixel.gray}</span>
          </div>
          <div className="px-2 pb-2">
            <button
              type="button"
              onClick={() => onApplyThreshold(pixel.gray)}
              className="h-6 w-full rounded-sm border border-line bg-raised text-badge text-dim hover:bg-active hover:text-fg"
            >
              设为阈值
            </button>
          </div>
        </>
      ) : null}
    </section>
  );
}