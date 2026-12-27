import { useEffect, useRef, useState } from 'react';
import type { MemoryType, PointerChain, Target } from './types';

const ROW_HEIGHT = 26;
const OVERSCAN = 6;

export function PointerResults({
  results,
  type,
  onAdd,
}: {
  results: PointerChain[];
  type: MemoryType;
  onAdd: (target: Target, type: MemoryType, value: string) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(400);

  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const measure = (): void => setHeight(element.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const start = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const end = Math.min(results.length, Math.ceil((scrollTop + height) / ROW_HEIGHT) + OVERSCAN);
  const visible = results.slice(start, end);
  const add = (chain: PointerChain): void =>
    onAdd({ module: chain.module, offset: chain.offset, offsets: chain.offsets }, type, '');

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="grid shrink-0 grid-cols-[3rem_3rem_minmax(0,1fr)_minmax(0,1.2fr)_4rem] items-center border-b border-line px-2 py-1 text-badge text-faint">
        <span>#</span>
        <span>层数</span>
        <span>模块 + 偏移</span>
        <span>指针链</span>
        <span />
      </div>
      <div
        ref={container}
        className="min-h-0 flex-1 overflow-auto"
        onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
      >
        <div style={{ height: results.length * ROW_HEIGHT, position: 'relative' }}>
          {visible.map((chain, index) => {
            const row = start + index;
            return (
              <div
                key={`${chain.module}:${chain.offset}:${row}`}
                className="grid grid-cols-[3rem_3rem_minmax(0,1fr)_minmax(0,1.2fr)_4rem] items-center px-2 text-badge hover:bg-raised"
                style={{ position: 'absolute', top: row * ROW_HEIGHT, left: 0, right: 0, height: ROW_HEIGHT }}
                onDoubleClick={() => add(chain)}
              >
                <span className="text-faint">{row + 1}</span>
                <span className="text-faint">{chain.depth}</span>
                <span className="truncate font-mono" title={`${chain.module}+${chain.offset}`}>
                  {chain.module}+{chain.offset}
                </span>
                <span className="truncate font-mono text-dim" title={chain.offsets.join(' -> ')}>
                  {chain.offsets.join(' -> ')}
                </span>
                <button type="button" className="gp-ghost" onClick={() => add(chain)}>
                  添加
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
