/**
 * 训练集预览：4 列缩略图网格（最多 12 张），每张叠加该画面的所有标注框；
 * 点击打开灯箱（大图框 + 每个框的类别列表 + 来源/尺寸/框数）。
 *
 * 纯展示：数据来自 `datasetPreview().samples`（只含已保存示例，不含历史残留帧）。
 */
import { Maximize2, X } from 'lucide-react';
import { memo, useState } from 'react';
import type { ReactNode } from 'react';

import type { DatasetBox, DatasetSample } from '@/lib/rpc';

const MAX_THUMBS = 12;
/** Category identity, not box index, determines the color across pages and lightboxes. */
function categoryColor(label: string): string {
  let hash = 0;
  for (const char of label.trim()) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return `hsl(${hash % 360} 75% 68%)`;
}

/** 兼容旧引擎：没有 boxList 时退回单个 rect。 */
function boxesOf(sample: DatasetSample): readonly DatasetBox[] {
  if (sample.boxList && sample.boxList.length > 0) {
    return sample.boxList;
  }
  return sample.rect ? [{ label: sample.label, rect: sample.rect }] : [];
}

function boxStyle(rect: readonly [number, number, number, number]): {
  left: string;
  top: string;
  width: string;
  height: string;
} {
  const [x, y, w, h] = rect;
  return {
    left: `${Math.max(0, Math.min(1, x)) * 100}%`,
    top: `${Math.max(0, Math.min(1, y)) * 100}%`,
    width: `${Math.max(0, Math.min(1 - Math.max(0, Math.min(1, x)), w)) * 100}%`,
    height: `${Math.max(0, Math.min(1 - Math.max(0, Math.min(1, y)), h)) * 100}%`,
  };
}

function badgeText(sample: DatasetSample): string {
  const labels = [...new Set(boxesOf(sample).map((box) => box.label))];
  const first = labels[0] ?? sample.label;
  return labels.length > 1 ? `${first} +${labels.length - 1}` : first;
}

export const DatasetSamples = memo(function DatasetSamples({ samples, totalImages }: { readonly samples: readonly DatasetSample[]; readonly totalImages?: number }): ReactNode {
  const shown = samples.slice(0, MAX_THUMBS);
  const [selected, setSelected] = useState<DatasetSample | null>(null);

  return (
    <section data-testid="dataset-samples" className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-body font-medium text-fg">样本预览</span>
        <span className="text-badge text-faint">
          {(totalImages ?? samples.length) > shown.length
            ? `${totalImages ?? samples.length} 张 · 预览 ${shown.length} 张`
            : shown.length ? `共 ${shown.length} 张` : null}
        </span>
      </div>

      {shown.length === 0 ? null : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,140px),160px))] items-start gap-2">
          {shown.map((sample, index) => (
            <button
              key={`${sample.source}-${index}`}
              type="button"
              data-testid={`dataset-sample-${index}`}
              title={`${badgeText(sample)} · ${boxesOf(sample).length} 框`}
              onClick={() => setSelected(sample)}
              style={{ aspectRatio: `${Math.max(1, sample.width)} / ${Math.max(1, sample.height)}` }}
              className="group relative w-full overflow-hidden rounded-sm border border-line bg-canvas hover:border-brand/60 focus-visible:outline focus-visible:outline-brand"
            >
              <img
                src={sample.image}
                alt={`${sample.label} 示例`}
                className="h-full w-full object-cover"
                draggable={false}
              />
              {boxesOf(sample).map((box, boxIndex) => (
                <span
                  key={`${box.label}-${boxIndex}`}
                  data-testid={`sample-box-${index}-${boxIndex}`}
                  className="pointer-events-none absolute border"
                  style={{ ...boxStyle(box.rect), borderColor: categoryColor(box.label) }}
                />
              ))}
              <span className="absolute right-0 bottom-0 left-0 truncate bg-black/60 px-1 text-[10px] text-white/90">
                {badgeText(sample)}
              </span>
              <Maximize2 className="absolute top-0.5 right-0.5 size-3 text-white/70 opacity-0 group-hover:opacity-100" />
            </button>
          ))}
        </div>
      )}

      {selected && shown.includes(selected) ? <SampleLightbox sample={selected} onClose={() => setSelected(null)} /> : null}
    </section>
  );
});

function SampleLightbox({
  sample,
  onClose,
}: {
  readonly sample: DatasetSample;
  readonly onClose: () => void;
}): ReactNode {
  const boxes = boxesOf(sample);
  return (
    <div
      data-testid="sample-preview"
      role="dialog"
      aria-modal="true"
      aria-label="样本预览"
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4"
      onMouseDown={onClose}
    >
      <div
        className="flex max-h-[92vh] w-[min(860px,94vw)] flex-col overflow-hidden rounded-md border border-line bg-panel"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="flex h-9 shrink-0 items-center gap-2 border-b border-line px-2 text-badge">
          <span className="truncate text-fg">{badgeText(sample)}</span>
          <span
            data-testid="sample-preview-source"
            className="min-w-0 flex-1 truncate text-faint"
            title={sample.source}
          >
            {sample.source}
          </span>
          <button
            type="button"
            data-testid="sample-preview-close"
            aria-label="关闭预览"
            onClick={onClose}
            className="flex size-6 shrink-0 items-center justify-center rounded-sm text-dim hover:bg-raised hover:text-fg"
          >
            <X className="size-3.5" />
          </button>
        </header>

        <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2 lg:flex-row">
          <div className="flex min-w-0 flex-1 self-center justify-center">
            <div
              data-testid="sample-preview-image-bounds"
              className="relative shrink-0 overflow-hidden bg-[#0b0d12]"
              style={{
                width: `min(100%, ${62 * Math.max(1, sample.width) / Math.max(1, sample.height)}vh)`,
                aspectRatio: `${Math.max(1, sample.width)} / ${Math.max(1, sample.height)}`,
              }}
            >
            <img
              src={sample.image}
              alt={`${sample.label} 大图`}
              className="block h-full w-full"
              draggable={false}
            />
            <div className="pointer-events-none absolute inset-0">
              {boxes.map((box, index) => (
                <span
                  key={`${box.label}-${index}`}
                  data-testid={`preview-box-${index}`}
                  className="absolute border"
                  style={{ ...boxStyle(box.rect), borderColor: categoryColor(box.label) }}
                />
              ))}
            </div>
            </div>
          </div>

          <aside className="flex shrink-0 flex-col gap-2 lg:w-56">
            <div className="flex items-center justify-between text-badge">
              <span className="text-fg">本图 {boxes.length} 个框</span>
              <span className="text-faint">
                {sample.width}×{sample.height}
              </span>
            </div>
            <ul data-testid="sample-preview-labels" className="flex flex-col gap-1 text-badge">
              {boxes.map((box, index) => (
                <li key={`${box.label}-${index}`} className="flex items-center gap-1.5 text-dim">
                  <span
                    className="inline-block size-2 shrink-0 rounded-sm border"
                    style={{ borderColor: categoryColor(box.label) }}
                  />
                  <span data-testid={`sample-preview-label-${index}`} className="truncate">
                    {box.label}
                  </span>
                </li>
              ))}
            </ul>
          </aside>
        </div>
      </div>
    </div>
  );
}
