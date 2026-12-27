import { type ReactNode, type SyntheticEvent } from 'react';

import { PanelShell } from '@/layout/shell/PanelShell';
import { ScreenHeaderActions } from './ScreenHeaderActions';
import { VIEWPORT_TOOL_DESCENDANTS, VIEWPORT_TOOL_GROUP } from '@/layout/shell/viewport-tool-style';

/** The default shell is deliberately unchanged; only navigation opts into viewport chrome. */
export function ScreenPaneFrame({
  viewportTools,
  primary,
  actions,
  tabStrip,
  titleExtra,
  hideTitle = false,
  children,
}: {
  readonly viewportTools: boolean;
  readonly primary?: ReactNode;
  readonly actions: ReactNode;
  /** 标题行上面的独立标签条（「画面」标题和设备标签都在这排；标题行只留功能按钮）。 */
  readonly tabStrip?: ReactNode;
  /** 标题旁的入口（没有已连接设备时的「添加设备」），跟着面板头一起进 Dock 标签头。 */
  readonly titleExtra?: ReactNode;
  /** 窄面板给工具让位：标题不是必须的，少几十像素就不会把 ⋮ 挤到第二行 */
  readonly hideTitle?: boolean;
  readonly children: ReactNode;
}): ReactNode {
  return viewportTools ? (
    <section aria-label="画面" className="flex h-full min-h-0 flex-col bg-canvas">
      {children}
    </section>
  ) : (
    <PanelShell title={hideTitle || tabStrip ? null : '画面'} tabStrip={tabStrip} titleExtra={titleExtra} actions={<ScreenHeaderActions primary={primary}>{actions}</ScreenHeaderActions>}>
      {children}
    </PanelShell>
  );
}

export function ScreenToolGroup({ label, floating, children }: { readonly label: string; readonly floating: boolean; readonly children: ReactNode }): ReactNode {
  return floating ? <div role="group" aria-label={label} className={`pointer-events-auto flex items-center gap-0.5 ${VIEWPORT_TOOL_GROUP} ${VIEWPORT_TOOL_DESCENDANTS} !p-0 [&_button:not([role=dialog]_button,[role=menu]_button)]:!h-5`}>{children}</div> : <>{children}</>;
}

function stopScreenEvent(event: SyntheticEvent): void {
  // Bubble, not capture: controls and their menus must still receive their own events.
  event.stopPropagation();
}

/** Sibling of the screen surface: the uncovered viewport remains fully interactive. */
export function ViewportToolGroups({
  primary,
  actions,
  displays,
}: {
  readonly primary?: ReactNode;
  readonly actions: ReactNode;
  readonly displays: ReactNode;
}): ReactNode {
  return (
    <div
      data-testid="screen-viewport-tools"
      className="pointer-events-none absolute inset-x-2 top-2 z-40 flex items-start justify-between gap-1"
      onPointerDown={stopScreenEvent}
      onPointerMove={stopScreenEvent}
      onPointerUp={stopScreenEvent}
      onPointerCancel={stopScreenEvent}
      onMouseDown={stopScreenEvent}
      onMouseMove={stopScreenEvent}
      onMouseUp={stopScreenEvent}
      onClick={stopScreenEvent}
      onDoubleClick={stopScreenEvent}
      onContextMenu={stopScreenEvent}
      onWheel={stopScreenEvent}
    >
      <div
        role="group"
        aria-label="画面工具"
        className="pointer-events-none flex min-w-0 flex-wrap items-center gap-1"
      >
        {primary}
        {actions}
      </div>
      <div
        data-testid="screen-viewport-displays"
        className={`pointer-events-auto ml-auto max-w-full empty:hidden ${VIEWPORT_TOOL_GROUP} ${VIEWPORT_TOOL_DESCENDANTS} [&>[data-testid=emulator-display-tabs]]:h-6 [&>[data-testid=emulator-display-tabs]]:gap-0.5 [&>[data-testid=emulator-display-tabs]]:border-0 [&>[data-testid=emulator-display-tabs]]:bg-transparent [&>[data-testid=emulator-display-tabs]]:px-0 [&>[data-testid=emulator-display-tabs]>span:first-child]:hidden [&_button[aria-current=true]]:bg-brand/15 [&_button[aria-current=true]]:text-brand`}
      >
        {displays}
      </div>
    </div>
  );
}
