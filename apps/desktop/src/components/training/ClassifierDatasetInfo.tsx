/** 分类器训练前的数据摘要：来源分组、单一来源警告、类别覆盖不足（阻止训练）。 */
import type { ReactNode } from 'react';

import type { DatasetGroup } from '@/lib/rpc';

export function ClassifierDatasetInfo({
  groups,
  blockers,
  ready,
}: {
  readonly groups: readonly DatasetGroup[];
  readonly blockers: readonly string[];
  /** false = 有硬性 blocker（例如类别太少 / 某类框数太少），不能训练 */
  readonly ready: boolean;
}): ReactNode {
  const blocked = !ready && blockers.length > 0;
  if (groups.length === 0 && !blocked) return null;
  return (
    <section data-testid="clf-dataset-info" aria-label="来源分组" className="flex min-w-0 flex-col gap-1.5 text-badge">
      {groups.length > 0 ? (
        <>
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-body font-medium text-fg">来源分组</h3>
            <span data-testid="clf-groups-count" className="text-faint">{groups.length} 个来源</span>
          </div>
          <ul data-testid="clf-groups" className="flex max-h-24 flex-col gap-0.5 overflow-y-auto text-[10px] text-dim">
            {groups.map((group) => (
              <li key={group.id} className="flex items-center justify-between gap-2">
                <span className="min-w-0 truncate" title={group.id}>{group.id}</span>
                <span className="shrink-0 tabular-nums text-faint">{group.images} 图 · {group.boxes} 框</span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {groups.length === 1 ? (
        <p data-testid="clf-single-source" role="status" className="text-[10px] leading-snug text-pending">
          单一来源：验证集与训练集同源，指标偏乐观
        </p>
      ) : null}
      {blocked ? (
        <ul data-testid="clf-blockers" role="alert" className="flex flex-col gap-0.5 text-[10px] text-failed">
          {blockers.map((line) => <li key={line}>{line}</li>)}
        </ul>
      ) : null}
    </section>
  );
}
