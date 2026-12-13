import type { ReactNode } from 'react';
import { useExtensionManager } from '@/features/extensions/extension-manager.store';
import { useUiStore } from '@/stores/ui.store';

/** Management lives in its dockable sidebar; settings retains a navigation entry only. */
export function ExtensionSettings(): ReactNode {
  return <div data-testid="extension-settings">
    <button type="button" className="h-7 rounded-sm border border-line px-2 text-badge text-dim hover:bg-raised" onClick={() => {
      useExtensionManager.getState().show();
      useUiStore.setState({ settingsOpen: false, rightPaneOpen: true });
    }}>打开扩展管理</button>
  </div>;
}
