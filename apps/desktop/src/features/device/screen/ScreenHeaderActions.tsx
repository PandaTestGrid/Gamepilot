import type { ReactNode } from 'react';

/**
 * 面板头的动作区：只负责把主工具和次工具排成可换行的一排。
 * 窄到什么放不下由 `ScreenPane` 统一判断，放不下的工具进同一个 ⋮「更多」菜单；
 * 这里不再自己做溢出菜单。
 */
export function ScreenHeaderActions({ primary, children }: { primary?: ReactNode; children: ReactNode }): ReactNode {
  return (
    <div data-testid="screen-header-actions" className="flex min-w-0 flex-wrap items-center gap-1">
      {primary}
      <div className="flex min-w-0 flex-wrap items-center gap-1">{children}</div>
    </div>
  );
}
