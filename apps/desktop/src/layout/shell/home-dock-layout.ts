import type { DockviewApi } from 'dockview-react';
import type { DockWorkspacePanel } from '@/layout/docking/DockWorkspace';
export const HOME_DOCK_KEY = 'gamepilot.home-dock.v1';
/** 右侧工作区列：默认宽度（px）。可拖它自己的分隔条调整并记住；窗口缩放和其他拖动不影响它。 */
export const WORKSPACE_DEFAULT_WIDTH = 280;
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
  add('workspace', 'editor', 'right');
  add('extensions', 'editor', 'left');
  add('runlog', 'editor', 'below');
  add('debug', 'runlog', 'within');
  add('chat', 'workspace', 'below');
  for (const panel of panels) if (!api.getPanel(panel.id)) add(panel.id, 'editor', 'right');
  api.getPanel('screen')?.api.setSize({ width: Math.round(api.width * 0.32) });
  api.getPanel('workspace')?.api.setSize({ width: WORKSPACE_DEFAULT_WIDTH });
  api.getPanel('extensions')?.api.setSize({ width: 320 });
  api.getPanel('runlog')?.api.setSize({ height: 180 });
  api.getPanel('debug')?.api.setSize({ height: 200 });
  api.getPanel('editor')?.api.setActive();
}
