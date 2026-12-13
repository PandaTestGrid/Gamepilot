import type { PerfApp } from './types';

/** 按应用名或包名搜索（不区分大小写）；名字命中的排在前面。 */
export function filterApps(apps: readonly PerfApp[], query: string): PerfApp[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return [...apps];
  const byName: PerfApp[] = [];
  const byId: PerfApp[] = [];
  for (const app of apps) {
    if (app.name.toLocaleLowerCase().includes(needle)) byName.push(app);
    else if (app.id.toLocaleLowerCase().includes(needle)) byId.push(app);
  }
  return [...byName, ...byId];
}
