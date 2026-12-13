/** 训练日志面板：等宽小字、时间戳、最多 200 行、自动滚到底。 */
import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';

export function TrainLogPanel({ lines }: { readonly lines: readonly string[] }): ReactNode {
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const node = boxRef.current;
    if (node) {
      node.scrollTop = node.scrollHeight;
    }
  }, [lines]);

  return (
    <section data-testid="ws-train-log" className="flex min-h-0 flex-col gap-1">
      <div className="flex items-center justify-between text-badge">
        <span className="font-medium text-fg">日志</span>
        <span className="text-[10px] text-faint">{lines.length} 行</span>
      </div>
      <div
        ref={boxRef}
        className="h-32 overflow-y-auto rounded-sm border border-line bg-canvas px-2 py-1 font-mono text-[10px] leading-relaxed text-dim"
      >
        {lines.length === 0 ? (
          <p className="text-faint">开始训练后，进度事件会记录在这里。</p>
        ) : (
          lines.map((line, index) => (
            <p key={`${index}-${line}`} className="truncate" title={line}>
              {line}
            </p>
          ))
        )}
      </div>
    </section>
  );
}
