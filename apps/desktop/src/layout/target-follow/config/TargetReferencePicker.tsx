import { useEffect, useRef, useState, type PointerEvent } from 'react';
import type { NavCapture } from '@/lib/rpc/nav';
import type { NormRect } from '@/types';
import { NAV_BUTTON } from '../../nav-common/navigation-theme';
export function TargetReferencePicker({ frame, onSelect, onCancel, label = '目标标记' }: { readonly frame: NavCapture; readonly onSelect: (roi: NormRect) => void; readonly onCancel: () => void; readonly label?: string }) {
  useEffect(() => {
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); onCancel(); } };
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  }, [onCancel]);
  const viewport = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState<number>();
  useEffect(() => {
    const node = viewport.current;
    if (!node) return;
    const measure = () => setWidth(Math.min(node.clientWidth, Math.max(0, node.clientHeight - 36) * frame.width / frame.height));
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure); observer.observe(node);
    return () => observer.disconnect();
  }, [frame.width, frame.height]);
  const start = useRef<readonly [number, number] | null>(null);
  const [rect, setRect] = useState<NormRect | null>(null);
  const point = (e: PointerEvent<HTMLDivElement>): readonly [number, number] => { const b = e.currentTarget.getBoundingClientRect(); return [Math.max(0, Math.min(1, (e.clientX - b.left) / b.width)), Math.max(0, Math.min(1, (e.clientY - b.top) / b.height))]; };
  return <div ref={viewport} className="flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center gap-2"><div aria-label="目标参考框选画布" className="relative w-full touch-none cursor-crosshair bg-canvas" style={{ aspectRatio: `${frame.width}/${frame.height}`, width: width && width > 0 ? width : '100%', flexShrink: 0 }} onPointerDown={e => { if (e.button !== 0) return; start.current = point(e); setRect(null); e.currentTarget.setPointerCapture(e.pointerId); }} onPointerMove={e => { const a = start.current; if (!a) return; const b = point(e); setRect([Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])]); }} onPointerUp={e => { const a = start.current; start.current = null; if (!a) return; const b = point(e); setRect([Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])]); }} onPointerCancel={() => { start.current = null; setRect(null); }}>
    <img src={frame.image.startsWith('data:') ? frame.image : `data:image/png;base64,${frame.image}`} alt="目标参考帧" draggable={false} className="pointer-events-none absolute inset-0 h-full w-full" />
    {rect ? <svg aria-hidden="true" viewBox="0 0 1 1" preserveAspectRatio="none" className="pointer-events-none absolute inset-0 h-full w-full text-brand"><rect x={rect[0]} y={rect[1]} width={rect[2]} height={rect[3]} fill="none" stroke="currentColor" strokeWidth={1.5} vectorEffect="non-scaling-stroke" /></svg> : null}
  </div><div className="flex gap-2"><button type="button" className={NAV_BUTTON} disabled={!rect || rect[2] * frame.width < 6 || rect[3] * frame.height < 6} onClick={() => { if (rect) onSelect(rect); }}>确认{label}</button><button type="button" className={NAV_BUTTON} onClick={onCancel}>取消框选</button></div></div>;
}
