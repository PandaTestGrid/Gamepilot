/**
 * 右下「黑板」面板：只显示引擎运行态投影出来的键值（只读），不参与条件绑定。
 *
 * 参考行为树编辑器的 Blackboard 面板；条件仍然直接选识别器图片，这里只是让运行时
 * 的 detections./scores./coords. 一眼可见，方便排查"为什么没命中"。
 */
import { Braces } from 'lucide-react';
import { type ReactNode } from 'react';

import { cn } from '@/lib/utils';

function valueText(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function dotClass(key: string): string {
  if (key.startsWith('detections.')) {
    return 'bg-brand';
  }
  if (key.startsWith('scores.')) {
    return 'bg-warn';
  }
  if (key.startsWith('coords.')) {
    return 'bg-ok';
  }
  return 'bg-dim';
}

export function PolicyBlackboardPanel({
  blackboard,
}: {
  readonly blackboard?: Readonly<Record<string, unknown>> | null;
}): ReactNode {
  const entries = Object.entries(blackboard ?? {});
  return (
    <div className="flex max-h-44 shrink-0 flex-col border-t border-line" data-testid="policy-blackboard">
      <div className="flex shrink-0 items-center gap-1.5 border-b border-line px-2 py-1 text-badge font-medium text-fg">
        <Braces className="size-3.5 text-dim" strokeWidth={1.75} />
        黑板
      </div>
      <div className="min-h-0 flex-1 overflow-auto px-2 py-1">
        {entries.length === 0 ? (
          <span className="text-[10px] text-faint">未运行</span>
        ) : (
          <div className="space-y-0.5">
            {entries.map(([key, value]) => {
              const text = valueText(value);
              return (
                <div key={key} className="flex items-center gap-1.5 text-[10px]" title={`${key}: ${text}`}>
                  <span className={cn('size-1.5 shrink-0 rounded-full', dotClass(key))} />
                  <span className="min-w-0 flex-1 truncate text-dim">{key}</span>
                  <span className="max-w-24 shrink-0 truncate font-mono text-faint">{text}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
