import type { DockviewApi } from 'dockview-react';
import type { DockWorkspacePanel } from '@/layout/docking/DockWorkspace';
export const HOME_DOCK_KEY = 'gamepilot.home-dock.v1';
/** 右侧工作区列：默认宽度就是最小宽度（px）。 */
export const WORKSPACE_MIN_WIDTH = 260;
export const WORKSPACE_DEFAULT_WIDTH = WORKSPACE_MIN_WIDTH;
/** 旧布局里右栏是窗口宽度的 24%：只迁移一次，之后尊重用户拖出来的宽度。 */
export const WORKSPACE_WIDTH_MIGRATION_KEY = 'gamepilot.home-dock.workspace-width.v1';
export function defaultHomeDock(api: DockviewApi, panels: readonly DockWorkspacePanel[]): void {
  api.clear();
  const add = (
    id: string,
    referencePanel?: string,
    direction: 'left' | 'right' | 'above' | 'below' | 'within' = 'right',
  ): void => {
    const panel = panels.find((item) => item.id === id);
    if (!panel) return;
    api.addPanel({
      id,
      title: panel.title,
      component: 'workspace',
      ...(referencePanel && api.getPanel(referencePanel) ? { position: { referencePanel, direction } } : {}),
    });
  };
  add('editor');
  add('screen', 'editor', 'left');
  add('materials', 'screen', 'below');
  add('workspace', 'editor', 'right');
  add('extensions', 'editor', 'left');
  add('runlog', 'editor', 'below');
  add('debug', 'runlog', 'within');
  add('chat', 'workspace', 'below');
  for (const panel of panels) if (!api.getPanel(panel.id)) add(panel.id, 'editor', 'right');
  api.getPanel('screen')?.api.setSize({ width: Math.round(api.width * 0.32) });
  api.getPanel('workspace')?.api.setSize({ width: WORKSPACE_DEFAULT_WIDTH });
  api.getPanel('extensions')?.api.setSize({ width: 320 });
  api.getPanel('materials')?.api.setSize({ height: 210 });
  api.getPanel('runlog')?.api.setSize({ height: 180 });
  api.getPanel('debug')?.api.setSize({ height: 200 });
  api.getPanel('editor')?.api.setActive();
}
