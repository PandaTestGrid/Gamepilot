import type { PerfMetric } from './types';

/** HappyPerf's metric groups as a compact checkbox tree. */
export function PerfMetricTree({
  metrics,
  selected,
  disabled,
  onToggle,
}: {
  metrics: PerfMetric[];
  selected: string[];
  disabled: boolean;
  onToggle: (key: string) => void;
}) {
  const groups = new Map<string, PerfMetric[]>();
  for (const metric of metrics) {
    const list = groups.get(metric.group) ?? [];
    list.push(metric);
    groups.set(metric.group, list);
  }
  return (
    <aside className="w-52 shrink-0 overflow-auto border-r border-line p-2 text-badge" aria-label="性能指标">
      {[...groups.entries()].map(([group, items]) => (
        <div key={group} className="mb-2">
          <div className="mb-0.5 text-faint">{group}</div>
          {items.map((metric) => (
            <label key={metric.key} className="flex cursor-pointer items-center gap-1.5 py-0.5" title={metric.key}>
              <input
                type="checkbox"
                className="size-3 accent-[var(--brand)]"
                checked={selected.includes(metric.key)}
                disabled={disabled}
                onChange={() => onToggle(metric.key)}
              />
              <span className="truncate text-dim">
                {metric.label}
                {metric.unit ? <span className="text-faint"> ({metric.unit})</span> : null}
              </span>
            </label>
          ))}
        </div>
      ))}
    </aside>
  );
}
