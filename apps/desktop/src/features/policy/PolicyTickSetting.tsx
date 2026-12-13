/**
 * 策略 Tick 间隔（工作流级）：每 N 个采集帧触发一次，写回 `workflow.json`
 * 的 `defaults.tick_every_frames`。N=1 表示按 `defaults.tick_ms` 定时；运行前生效。
 */
import { type ReactNode, useEffect, useId, useState } from 'react';

import { graphGet, graphSave, type GraphPayload } from '@/lib/rpc';
import { cn } from '@/lib/utils';
import { useToastStore } from '@/stores/toast.store';

const OPTIONS = [
  { value: 1, label: '默认（按 tick_ms）' },
  { value: 2, label: '每 2 帧' },
  { value: 3, label: '每 3 帧' },
  { value: 5, label: '每 5 帧' },
  { value: 10, label: '每 10 帧' },
] as const;

function framesOf(defaults: Readonly<Record<string, unknown>>): number {
  const raw = defaults.tick_every_frames;
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= 1 ? Math.trunc(raw) : 1;
}

export function PolicyTickSetting({
  workflowRoot,
  compact = false,
}: {
  readonly workflowRoot: string;
  /** 放进详情面板时不要整行边框/底色 */
  readonly compact?: boolean;
}): ReactNode {
  const selectId = useId();
  const [graph, setGraph] = useState<GraphPayload | null>(null);
  const [frames, setFrames] = useState(1);

  useEffect(() => {
    let cancelled = false;
    graphGet()
      .then((payload) => {
        if (cancelled) {
          return;
        }
        setGraph(payload);
        setFrames(framesOf(payload.defaults));
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          useToastStore.getState().push(`读取 Tick 设置失败：${String(cause)}`);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [workflowRoot]);

  const onChange = (value: string): void => {
    const next = Math.max(1, Math.trunc(Number(value) || 1));
    setFrames(next);
    if (!graph) {
      return;
    }
    const payload: GraphPayload = {
      ...graph,
      defaults: { ...graph.defaults, tick_every_frames: next },
    };
    setGraph(payload);
    graphSave(payload).catch((cause: unknown) => {
      useToastStore.getState().push(`保存 Tick 设置失败：${String(cause)}`);
    });
  };

  return (
    <div
      className={cn(
        'flex shrink-0 items-center gap-2 text-badge text-dim',
        compact ? '' : 'border-b border-line bg-raised/20 px-2 py-1',
      )}
      data-testid="policy-tick-setting"
    >
      <label htmlFor={selectId} className="text-[10px] text-faint">
        Tick
      </label>
      <select
        id={selectId}
        aria-label="Tick 间隔"
        value={frames}
        disabled={!graph}
        onChange={(event) => onChange(event.target.value)}
        className="h-5 rounded-sm border border-line bg-canvas px-1 text-badge text-fg focus:border-brand focus:outline-none"
      >
        {OPTIONS.map((item) => (
          <option key={item.value} value={item.value} className="bg-canvas text-fg">
            {item.label}
          </option>
        ))}
        {!OPTIONS.some((item) => item.value === frames) ? (
          <option value={frames} className="bg-canvas text-fg">
            每 {frames} 帧
          </option>
        ) : null}
      </select>
    </div>
  );
}
