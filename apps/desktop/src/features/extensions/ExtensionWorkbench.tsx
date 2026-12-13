import { useEffect, type ReactNode } from 'react';
import { listExtensions } from '@/lib/rpc/extensions';
import { isTauriEnv, openPaneWindow } from '@/lib/window/windows';
import { useExtensionWorkbench } from './extension-workbench.store';

export function ExtensionWorkbench({ children }: { children: ReactNode }): ReactNode {
  const panels = useExtensionWorkbench((state) => state.panels);
  const close = useExtensionWorkbench((state) => state.close);
  useEffect(() => {
    let active = true;
    const refresh = (): void => { void listExtensions().then((result) => { if (active) {
      const enabled = result.extensions.filter((item) => item.enabled && item.installed);
      for (const panel of useExtensionWorkbench.getState().panels) if (!enabled.some((item) => item.id === panel.extensionId)) useExtensionWorkbench.getState().closeExtension(panel.extensionId);
    } }).catch(() => undefined); };
    refresh(); window.addEventListener('gamepilot:extensions-changed', refresh); window.addEventListener('storage', refresh);
    return () => { active = false; window.removeEventListener('gamepilot:extensions-changed', refresh); window.removeEventListener('storage', refresh); };
  }, []);
  useEffect(() => {
    for (const item of panels.filter((panel) => panel.location === 'window')) {
      if (!isTauriEnv()) { useExtensionWorkbench.getState().relocate(item.extensionId, item.panel.id, 'right'); continue; }
      void openPaneWindow('extension', item.extensionId, item.panel.id).then(() => close(item.extensionId, item.panel.id)).catch(() => useExtensionWorkbench.getState().relocate(item.extensionId, item.panel.id, 'right'));
    }
  }, [panels, close]);
  return children;
}
