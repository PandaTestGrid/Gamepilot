import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import type { VideoMark } from '../yolo/YoloVideoStage';

/** 编辑器的位置（父区域内的相对比例，0 = 贴左上，1 = 贴右下）。 */
interface Anchor {
  readonly x: number;
  readonly y: number;
}

/** 记录位置：切换数据集/帧、重开弹窗都停在同一个地方。 */
const STORAGE_KEY = 'gamepilot.yolo-editor-position.v1';
/** 与父区域边缘留的空隙。 */
const PAD = 8;
const DEFAULT_ANCHOR: Anchor = { x: 1, y: 1 };

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function loadAnchor(): Anchor {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_ANCHOR;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return DEFAULT_ANCHOR;
    const { x, y } = parsed as { x?: unknown; y?: unknown };
    if (typeof x !== 'number' || typeof y !== 'number') return DEFAULT_ANCHOR;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return DEFAULT_ANCHOR;
    return { x: clamp01(x), y: clamp01(y) };
  } catch {
    return DEFAULT_ANCHOR;
  }
}

function saveAnchor(anchor: Anchor): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ x: anchor.x, y: anchor.y }));
  } catch {
    // 隐私模式/存储被禁用：位置只在本次挂载内有效，不影响标注
  }
}

/** 面板可移动的范围（父区域去掉内边距和面板自身尺寸）。 */
function measureBounds(panel: HTMLElement | null): { maxX: number; maxY: number } | null {
  const parent = panel?.parentElement;
  if (!panel || !parent) return null;
  const box = panel.getBoundingClientRect();
  const area = parent.getBoundingClientRect();
  return {
    maxX: Math.max(0, area.width - box.width - PAD * 2),
    maxY: Math.max(0, area.height - box.height - PAD * 2),
  };
}

function CategoryInput({ selected, classes, onRename }: {
  readonly selected: VideoMark;
  readonly classes: readonly string[];
  readonly onRename?: (id: string, label: string) => void;
}): ReactNode {
  const [draft, setDraft] = useState<string | null>(null);
  if (selected.sample) return <input aria-label="标注类别" value={draft ?? selected.label} readOnly={!onRename}
    onChange={(event) => { setDraft(event.target.value); if (event.target.value.trim()) onRename?.(selected.id, event.target.value); }}
    onBlur={() => setDraft(null)} className="h-6 min-w-0 rounded-sm border border-line bg-canvas px-2 text-fg focus:border-brand focus:outline-none" />;
  const options = [...new Set([...classes, selected.label].map((label) => label.trim()).filter(Boolean))];
  return (
    <select aria-label="标注类别" value={selected.label} disabled={!onRename}
      onChange={(event) => onRename?.(selected.id, event.target.value)}
      className="h-6 min-w-0 rounded-sm border border-line bg-canvas px-2 text-fg focus:border-brand focus:outline-none">
      {options.map((label) => <option key={label} value={label}>{label}</option>)}
    </select>
  );
}

export function AnnotationFloatingEditor({
  selected, marks, classes = [], onSelect, onRename, onDelete,
}: {
  readonly selected: VideoMark;
  readonly marks: readonly VideoMark[];
  readonly classes?: readonly string[];
  readonly onSelect?: (id: string | null) => void;
  readonly onRename?: (id: string, label: string) => void;
  readonly onDelete?: (id: string) => void;
}): ReactNode {
  const panel = useRef<HTMLElement>(null);
  const drag = useRef<{ pointerX: number; pointerY: number; left: number; top: number; maxX: number; maxY: number } | null>(null);
  const [anchor, setAnchor] = useState<Anchor>(loadAnchor);
  const [bounds, setBounds] = useState<{ maxX: number; maxY: number } | null>(null);
  // 画面区域尺寸变化（窗口缩放/侧栏展开）时重新算可移动范围，位置按比例保留。
  useLayoutEffect(() => {
    const sync = (): void => {
      const next = measureBounds(panel.current);
      if (next) setBounds(next);
    };
    sync();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', sync);
      return () => window.removeEventListener('resize', sync);
    }
    const observer = new ResizeObserver(sync);
    const parent = panel.current?.parentElement;
    if (parent) observer.observe(parent);
    return () => observer.disconnect();
  }, []);
  const style = bounds
    ? { left: PAD + Math.round(bounds.maxX * anchor.x), top: PAD + Math.round(bounds.maxY * anchor.y) }
    : // 还没量到尺寸时先按右下角摆，量到之后按比例落到同一个位置
      { right: PAD, bottom: PAD };
  const sample = selected.sample === true;
  const title = sample ? '样本编辑器' : '标注编辑器';
  const categoryNames = [...new Set([...classes, ...marks.filter((mark) => (mark.sample === true) === sample).map((mark) => mark.label), selected.label].map((name) => name.trim()).filter(Boolean))];
  return (
    <section ref={panel} aria-label={title} style={style}
      className="absolute z-30 flex w-48 max-w-[calc(100%-16px)] flex-col overflow-hidden rounded-sm border border-line bg-panel text-badge shadow-lg"
      onPointerDown={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
      <header aria-label={`移动${title}`}
        className="flex h-7 cursor-move touch-none select-none items-center justify-between border-b border-line bg-raised px-2"
        onPointerDown={(event) => {
          if (event.button !== 0 || (event.target as HTMLElement).closest('button')) return;
          const element = panel.current;
          const parent = element?.parentElement;
          const next = measureBounds(element);
          if (!element || !parent || !next) return;
          event.preventDefault();
          const box = element.getBoundingClientRect();
          const area = parent.getBoundingClientRect();
          setBounds(next);
          drag.current = {
            pointerX: event.clientX,
            pointerY: event.clientY,
            left: Math.min(next.maxX, Math.max(0, box.left - area.left - PAD)),
            top: Math.min(next.maxY, Math.max(0, box.top - area.top - PAD)),
            maxX: next.maxX,
            maxY: next.maxY,
          };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          const start = drag.current;
          if (!start) return;
          const left = Math.min(start.maxX, Math.max(0, start.left + event.clientX - start.pointerX));
          const top = Math.min(start.maxY, Math.max(0, start.top + event.clientY - start.pointerY));
          start.left = left;
          start.top = top;
          setAnchor({ x: start.maxX > 0 ? left / start.maxX : 0, y: start.maxY > 0 ? top / start.maxY : 0 });
        }}
        onPointerUp={(event) => {
          const start = drag.current;
          drag.current = null;
          if (start) {
            saveAnchor({
              x: start.maxX > 0 ? start.left / start.maxX : 0,
              y: start.maxY > 0 ? start.top / start.maxY : 0,
            });
          }
          if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
        }}
        onPointerCancel={() => { drag.current = null; }} onLostPointerCapture={() => { drag.current = null; }}>
        <h3 className="font-medium text-fg">{title}</h3>
        <button type="button" aria-label="关闭标注编辑器" onClick={() => onSelect?.(null)} className="grid size-5 place-items-center text-dim hover:bg-raised hover:text-fg"><X className="size-3" /></button>
      </header>
      <div className="flex flex-col gap-2 p-2">
        <CategoryInput key={selected.id} selected={selected} classes={[...classes, ...marks.map((mark) => mark.label)]} onRename={onRename} />
        <div className="flex justify-between gap-2">
          <button type="button" disabled={!onDelete} onClick={() => onDelete?.(selected.id)} className="h-6 rounded-sm border border-failed/40 px-2 text-failed hover:bg-failed/10 disabled:opacity-40">{sample ? '删除样本' : '删除标注'}</button>
          <button type="button" onClick={() => onSelect?.(null)} className="h-6 rounded-sm border border-brand/50 px-2 text-brand hover:bg-brand/10">完成</button>
        </div>
      </div>
      <div role="listbox" aria-label="可选类别" className="max-h-32 overflow-y-auto border-t border-line">
        {categoryNames.map((name) => (
          <button key={name} type="button" role="option" aria-selected={name === selected.label.trim()} disabled={!onRename}
            onClick={() => onRename?.(selected.id, name)}
            className={`flex h-6 w-full items-center gap-2 px-2 text-left disabled:opacity-40 ${name === selected.label.trim() ? 'bg-brand/15 text-fg' : 'text-dim hover:bg-raised'}`}>
            <span className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: marks.find((mark) => mark.label.trim() === name)?.color ?? selected.color }} />
            <span className="min-w-0 flex-1 truncate">{name}</span>
          </button>
        ))}
      </div>
    </section>
  );
}
