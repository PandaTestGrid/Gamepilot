import type { ReactNode } from 'react';
import { ExtensionUiView } from './ExtensionUiView';
import { ExtensionWebView } from './ExtensionWebView';
import { useExtensionPanel } from './use-extension-panel';

/** Renders the same mounted panel used by both the workbench and AI tests. */
export function ExtensionPanelHost({
  extensionId,
  panelId,
  registerForAgent = false,
}: {
  extensionId: string;
  panelId: string;
  registerForAgent?: boolean;
}): ReactNode {
  const { payload, error, busy, onAction } = useExtensionPanel(extensionId, panelId, registerForAgent);
  const alert = error !== null ? <div role="alert" className="break-words p-2 text-badge text-failed">{error}</div> : null;
  if (!payload) return alert;

  if (payload.kind === 'web') {
    return (
      <div className="flex h-full min-h-0 flex-col" data-extension-view={panelId}>
        <ExtensionWebView extensionId={extensionId} version={payload.extension.version}
          title={payload.view.title} html={payload.html} />
      </div>
    );
  }

  return (
    <div className="h-full min-h-0 overflow-auto bg-canvas p-3 text-body text-fg" data-extension-view={panelId}>
      <div className="w-full max-w-3xl">
        {alert}
        <ExtensionUiView ui={payload.ui} busy={busy} onAction={onAction} />
      </div>
    </div>
  );
}
