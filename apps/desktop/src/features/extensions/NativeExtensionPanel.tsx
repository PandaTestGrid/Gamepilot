import { useEffect, useState, type ReactNode } from 'react';
import type { ExtensionPanelPayload } from '@/lib/rpc/extensions';
import { DouzeroApp } from '../douzero-extension/DouzeroApp';
import { GoApp } from '../go-extension/GoApp';
import { PerfDeckPanel } from '../perfdeck-extension/PerfDeckPanel';
import { GomokuApp } from '../gomoku-extension/GomokuApp';
import { PikafishApp } from '../pikafish-extension/PikafishApp';
import { createHostExtensionSdk, type HostExtensionSdk } from './host-extension-sdk';

interface HostView {
  readonly view: string;
  /** 面板必须同时具备的权限，缺一个就走「不支持」。 */
  readonly permissions: readonly string[];
  readonly Component: (props: { sdk: HostExtensionSdk }) => ReactNode;
}

/** 只允许内置、评审过的宿主视图；扩展自带的 HTML/JS 一律不执行。 */
const HOST_VIEWS: readonly HostView[] = [
  {
    view: 'douzero.assistant.v1',
    permissions: ['vision.read', 'storage', 'model.infer'],
    Component: DouzeroApp,
  },
  {
    view: 'pikafish.assistant.v1',
    permissions: ['storage', 'model.infer'],
    Component: PikafishApp,
  },
  {
    view: 'gomoku.assistant.v1',
    permissions: ['storage', 'model.infer'],
    Component: GomokuApp,
  },
  {
    view: 'go.assistant.v1',
    permissions: ['storage', 'model.infer'],
    Component: GoApp,
  },
  {
    view: 'perfdeck.perf.v1',
    permissions: ['perf.read', 'perf.control'],
    Component: PerfDeckPanel,
  },
];

function resolveView(payload: ExtensionPanelPayload, extensionId: string, panelId: string): HostView | null {
  if (payload.renderer !== 'host' || payload.panel.entry || payload.extension.id !== extensionId) return null;
  if (payload.panel.id !== panelId) return null;
  const view = HOST_VIEWS.find((candidate) => candidate.view === payload.panel.view);
  if (!view) return null;
  if (!view.permissions.every((permission) => payload.permissions.includes(permission))) return null;
  return view;
}

export function NativeExtensionPanel({
  extensionId,
  panelId,
  payload,
}: {
  extensionId: string;
  panelId: string;
  payload: ExtensionPanelPayload;
}): ReactNode {
  const [bridge, setBridge] = useState<ReturnType<typeof createHostExtensionSdk> | null>(null);
  const view = resolveView(payload, extensionId, panelId);
  const supported = view !== null;
  useEffect(() => {
    if (!supported) return;
    const connection = createHostExtensionSdk(extensionId, payload.permissions);
    let active = true;
    queueMicrotask(() => { if (active) setBridge(connection); });
    return () => { active = false; connection.dispose(); };
  }, [extensionId, payload, supported]);
  if (!view)
    return (
      <div role="alert" className="p-2 text-badge text-failed">
        不支持的宿主扩展面板
      </div>
    );
  if (!bridge) return null;
  const View = view.Component;
  return (
    <div
      className="h-full min-h-0 overflow-auto bg-canvas text-fg"
      style={{ containerType: 'inline-size' }}
      data-extension-renderer="host"
      data-extension-version={payload.extension.version}
    >
      <View sdk={bridge.sdk} />
    </div>
  );
}
