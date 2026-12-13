import { Check, Square } from 'lucide-react';
import { IMAGE_ICON_BUTTON } from './ImageActionToolbar';
import { NAV_FIELD } from '../../nav-common/navigation-theme';
import type { MapImageEditingController } from './use-map-image-editing';

/** Transient results for crop/OCR commands; no permanent image property panel. */
export function MapImageToolDetails({ controller: edit, width, height }: {
  readonly controller: MapImageEditingController; readonly width: number; readonly height: number;
}) {
  if (!edit.cropOpen && !edit.ocrPending && !edit.text && !edit.error) return null;
  return <aside aria-label="图片工具" className="flex flex-col gap-2 bg-panel p-2 text-badge text-dim">
    {edit.error ? <p role="alert" className="break-words text-failed">{edit.error}</p> : null}
    {edit.cropOpen ? <div className="flex flex-col gap-2">
      <span className="tabular-nums">原图 {width} × {height} px</span>
      <div className="grid grid-cols-2 gap-2">{['X', 'Y', '宽', '高'].map((label, index) => <label key={label} className="flex items-center gap-1">
        <span className="w-4 shrink-0">{label}</span>
        <input aria-label={`裁剪${label}`} className={`${NAV_FIELD} min-w-0 w-full`} type="number" value={edit.crop[index] ?? ''} disabled={edit.disabled}
          onChange={event => edit.setCrop(values => values.map((value, position) => position === index ? event.target.value : value))} />
      </label>)}</div>
      <button type="button" title="应用裁剪" aria-label="应用裁剪" className={IMAGE_ICON_BUTTON} disabled={edit.disabled} onClick={edit.applyCrop}><Check className="size-3.5" /></button>
    </div> : null}
    {edit.ocrPending ? <button type="button" className={IMAGE_ICON_BUTTON} title="取消 OCR" aria-label="取消 OCR" onClick={edit.cancelOcr}><Square className="size-3.5" /></button> : null}
    {edit.text ? <textarea aria-label="OCR 结果" readOnly value={edit.text} className="h-40 w-full select-text rounded-sm border border-line bg-canvas p-2 text-body text-fg" /> : null}
  </aside>;
}
