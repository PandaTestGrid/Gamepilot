import { useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { DockPanelChromeContext, UNDOCKED_PANEL_CHROME } from './dock-panel-chrome-context';

export function useDockPanelChrome() { return useContext(DockPanelChromeContext); }
/** The original header is rendered inside Dockview's supported native draggable tab. */
export function DockPanelHeader({ children }: { children?: ReactNode }): ReactNode {
  const { docked, headerTarget } = useDockPanelChrome();
  return docked ? headerTarget ? createPortal(children, headerTarget) : null : children;
}
/** Compatibility for custom panes; prefer portaling their complete original header. */
export function DockPanelHeaderActions({ children }: { children?: ReactNode }): ReactNode {
  const { docked, headerTarget } = useDockPanelChrome();
  return docked ? headerTarget ? createPortal(children, headerTarget) : null : children;
}
/** Nested functional panels keep their own chrome instead of consuming their parent's dock header. */
export function UndockedPanelContent({ children }: { children: ReactNode }): ReactNode {
  return <DockPanelChromeContext.Provider value={UNDOCKED_PANEL_CHROME}>{children}</DockPanelChromeContext.Provider>;
}
