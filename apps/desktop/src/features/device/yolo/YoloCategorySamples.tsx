import { Check, X } from 'lucide-react';
import type { ReactNode } from 'react';

import type { YoloSettingsPanelProps } from '@/features/device/yolo/YoloSettingsPanel';
import { isSampleMark } from '@/features/device/yolo/dialog/types';
import { exampleThumbnailStyle } from '@/lib/recognizer/yolo-example-thumbnail';
import { cn } from '@/lib/utils';

type Props = Pick<YoloSettingsPanelProps,
  'marks' | 'selectedMarkId' | 'onJumpToMark' | 'toggleMark' | 'removeMark' | 'setMarks' | 'refsDirtyRef'> & {
  /** 该文件夹的类别名：只列出属于它的图片样本。 */
  readonly category: string;
};

const TILE = 40;

/**
 * 类别文件夹里的样本：一格一张小图（名字就是类别名，不再重复）。
 * 点图选中并跳到原图；左上角勾选启用，悬停右上角删除。
 */
export function YoloCategorySamples({
  category, marks, selectedMarkId, onJumpToMark, toggleMark, removeMark,
}: Props): ReactNode {
  const samples = marks.filter((mark) => isSampleMark(mark) && mark.label.trim() === category);
  if (!samples.length) return null;
  return (
    <div className="flex min-w-0 flex-wrap gap-1.5">
      {samples.map((mark, index) => {
        const selected = selectedMarkId === mark.id;
        return (
          <div key={mark.id} className="group relative shrink-0" style={{ width: TILE, height: TILE }}>
            <button
              type="button"
              data-testid={`yolo-mark-source-${mark.id}`}
              aria-label={`跳到样本 ${index + 1} 的原图`}
              aria-pressed={selected}
              onClick={() => onJumpToMark?.(mark.id)}
              className={cn(
                'block size-full overflow-hidden rounded-sm border bg-canvas',
                selected ? 'border-brand ring-1 ring-brand' : 'border-line hover:border-dim',
                !mark.enabled && 'opacity-35 grayscale',
              )}
            >
              <span
                aria-hidden
                data-testid={`yolo-mark-thumb-${mark.id}`}
                className="block size-full bg-no-repeat"
                style={exampleThumbnailStyle(mark.image, mark.rect, mark.width, mark.height, TILE - 2)}
              />
            </button>
            <label
              className={cn(
                'absolute left-0.5 top-0.5 grid size-3.5 cursor-pointer place-items-center rounded-[2px] border',
                mark.enabled ? 'border-brand bg-brand text-[#0b0d12]' : 'border-dim bg-canvas/80 text-transparent',
                mark.enabled && 'opacity-0 group-hover:opacity-100 has-[:focus-visible]:opacity-100',
              )}
            >
              <input
                type="checkbox"
                data-testid={`yolo-mark-toggle-${mark.id}`}
                aria-label={`启用样本 ${index + 1}`}
                checked={mark.enabled}
                onChange={() => toggleMark(mark.id)}
                className="sr-only"
              />
              <Check className="size-2.5" strokeWidth={3} />
            </label>
            <button
              type="button"
              data-testid={`yolo-mark-remove-${mark.id}`}
              aria-label={`删除样本 ${index + 1}`}
              title="删除这个样本"
              onClick={() => removeMark(mark.id)}
              className="absolute right-0.5 top-0.5 grid size-3.5 place-items-center rounded-[2px] bg-canvas/85 text-dim opacity-0 hover:bg-failed hover:text-[#0b0d12] group-hover:opacity-100 focus-visible:opacity-100"
            >
              <X className="size-2.5" strokeWidth={2.5} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
