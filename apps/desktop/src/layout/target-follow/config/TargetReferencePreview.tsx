import { useState } from 'react';
import type { NormRect } from '@/types';

/** Crop only the selected marker from its exact reference frame; no duplicate gallery. */
export function TargetReferencePreview({ image, roi }: { readonly image: string; readonly roi: NormRect }) {
  const [size, setSize] = useState<readonly [number, number] | null>(null);
  return <figure className="flex min-w-0 items-center gap-3">
    <img src={image} alt="" className="hidden" onLoad={e => setSize([e.currentTarget.naturalWidth, e.currentTarget.naturalHeight])} />
    {size ? <svg role="img" aria-label="已选目标标记" viewBox={`${roi[0] * size[0]} ${roi[1] * size[1]} ${roi[2] * size[0]} ${roi[3] * size[1]}`} className="size-12 shrink-0 rounded-sm bg-canvas"><image href={image} width={size[0]} height={size[1]} /></svg> : null}
    <figcaption className="text-dim">目标标记已选择</figcaption>
  </figure>;
}
