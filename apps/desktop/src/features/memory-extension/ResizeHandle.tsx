import { useRef, type PointerEvent as ReactPointerEvent } from 'react';

export function ResizeHandle({
  axis,
  onDrag,
}: {
  axis: 'x' | 'y';
  onDrag: (delta: number) => void;
}) {
  const last = useRef<number | null>(null);

  function begin(event: ReactPointerEvent<HTMLDivElement>): void {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    last.current = axis === 'x' ? event.clientX : event.clientY;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = axis === 'x' ? 'col-resize' : 'row-resize';
  }

  function move(event: ReactPointerEvent<HTMLDivElement>): void {
    if (last.current === null) return;
    const position = axis === 'x' ? event.clientX : event.clientY;
    const delta = position - last.current;
    last.current = position;
    if (delta !== 0) onDrag(delta);
  }

  function finish(event: ReactPointerEvent<HTMLDivElement>): void {
    if (last.current === null) return;
    last.current = null;
    document.body.style.userSelect = '';
    document.body.style.cursor = '';
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // Pointer capture may already be released by the browser.
    }
  }

  return (
    <div
      role="separator"
      aria-orientation={axis === 'y' ? 'horizontal' : 'vertical'}
      title="拖动调整布局"
      tabIndex={0}
      className={`group flex shrink-0 touch-none items-center justify-center bg-panel ${
        axis === 'y' ? 'h-1.5 w-full cursor-row-resize flex-col' : 'h-full w-1.5 cursor-col-resize flex-row'
      }`}
      onPointerDown={begin}
      onPointerMove={move}
      onPointerUp={finish}
      onPointerCancel={finish}
      onKeyDown={(event) => {
        const step = 16;
        if (axis === 'y' && event.key === 'ArrowUp') {
          event.preventDefault();
          onDrag(-step);
        } else if (axis === 'y' && event.key === 'ArrowDown') {
          event.preventDefault();
          onDrag(step);
        } else if (axis === 'x' && event.key === 'ArrowLeft') {
          event.preventDefault();
          onDrag(-step);
        } else if (axis === 'x' && event.key === 'ArrowRight') {
          event.preventDefault();
          onDrag(step);
        }
      }}
    >
      <span
        className={`bg-line transition-colors group-hover:bg-brand ${
          axis === 'y' ? 'h-px w-full' : 'h-full w-px'
        }`}
      />
    </div>
  );
}
