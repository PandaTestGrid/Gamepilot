import { useEffect, useRef, useState } from 'react';
import type { MemoryType, ScanResult } from './types';

const ROW_HEIGHT = 24;
const OVERSCAN = 10;

function textValue(value: string | number | undefined): string {
  return value === undefined ? '' : String(value);
}

export function ScanResults({
  results,
  type,
  onAdd,
  onSelect,
  selectedAddress,
  showValues = true,
}: {
  results: ScanResult[];
  type: MemoryType;
  onAdd: (address: string, type: MemoryType, value: string) => void;
  onSelect?: (address: string) => void;
  selectedAddress?: string;
  showValues?: boolean;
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
  const columns = showValues
    ? 'grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)_minmax(0,1fr)_2rem]'
    : 'grid-cols-[minmax(0,1fr)_2rem]';

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div
        className={`grid shrink-0 ${columns} items-center border-b border-line bg-panel px-2 py-1 text-badge text-faint`}
      >
        <span>地址</span>
        {showValues ? (
          <>
            <span>当前值</span>
            <span>先前值</span>
          </>
        ) : null}
        <span />
      </div>
      <div
        ref={container}
        className="min-h-0 flex-1 overflow-auto"
        onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
      >
        <div style={{ height: results.length * ROW_HEIGHT, position: 'relative' }}>
          {visible.map((item, index) => {
            const row = start + index;
            const selected = selectedAddress === item.address;
            return (
              <div
                key={`${item.address}:${row}`}
                className={`grid ${columns} items-center px-2 text-badge ${
                  selected ? 'bg-active text-fg' : 'hover:bg-raised'
                }`}
                style={{ position: 'absolute', top: row * ROW_HEIGHT, left: 0, right: 0, height: ROW_HEIGHT }}
                onClick={() => onSelect?.(item.address)}
                onDoubleClick={() => onAdd(item.address, type, textValue(item.value))}
              >
                <span className="truncate font-mono">{item.address}</span>
                {showValues ? (
                  <>
                    <span className="truncate font-mono">{textValue(item.value)}</span>
                    <span className="truncate font-mono text-faint">{textValue(item.previous)}</span>
                  </>
                ) : null}
                <button
                  type="button"
                  className="gp-ghost px-1"
                  title="添加到地址表"
                  onClick={(event) => {
                    event.stopPropagation();
                    onAdd(item.address, type, textValue(item.value));
                  }}
                >
                  +
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
