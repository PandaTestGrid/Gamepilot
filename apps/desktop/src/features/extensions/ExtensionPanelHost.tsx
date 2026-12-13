import { useEffect, useRef, useState, type ReactNode } from 'react';
import { listExtensions, loadExtensionPanel, type ExtensionPanelPayload } from '@/lib/rpc/extensions';
import { NativeExtensionPanel } from './NativeExtensionPanel';
import { WebExtensionPanel } from './WebExtensionPanel';
import { messageOf } from '@/lib/errors';

/** Loads host-rendered panels and sandboxed web panels declared by the extension. */
export function ExtensionPanelHost({
  extensionId,
  panelId,
}: {
  extensionId: string;
  panelId: string;
}): ReactNode {
  const [revision, setRevision] = useState(0);
  const key = `${extensionId}/${panelId}/${revision}`;
  const [loaded, setLoaded] = useState<{ key: string; payload: ExtensionPanelPayload } | null>(null);
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);
  const generation = useRef(0);
  useEffect(() => {
    let active = true;
    const request = ++generation.current;
    let validation = 0;
    const current = (): boolean => active && request === generation.current;
    void loadExtensionPanel(extensionId, panelId)
      .then((payload) => {
        if (!current()) return;
        if (payload.renderer !== 'host' && payload.renderer !== 'web') {
          setFailure({ key, message: '此扩展使用了不支持的面板渲染方式' });
          return;
        }
        if (payload.renderer === 'web' && !payload.html) {
          setFailure({ key, message: '此扩展的 Web 面板缺少入口 HTML' });
          return;
        }
        setLoaded({ key, payload });
        setFailure(null);
      })
      .catch((cause: unknown) => {
        if (current()) setFailure({ key, message: messageOf(cause) });
      });
    const validate = (): void => {
      const epoch = ++validation;
      // Revoke the current panel immediately while validating a changed installation.
      ++generation.current;
      setLoaded(null);
      void listExtensions()
        .then((result) => {
          if (!active || epoch !== validation) return;
          if (
            !Array.isArray(result.extensions) ||
            !result.extensions.some((item) => item.id === extensionId && item.enabled && item.installed)
          ) {
            setFailure({ key, message: '扩展已禁用或卸载' });
          } else {
            setFailure(null);
            setRevision((value) => value + 1);
          }
        })
        .catch(() => {
          if (active && epoch === validation) setFailure({ key, message: '扩展不可用' });
        });
    };
    const storageChanged = (event: StorageEvent): void => {
      if (event.key === 'gamepilot:extensions-revision' || event.key === null) validate();
    };
    window.addEventListener('gamepilot:extensions-changed', validate);
    window.addEventListener('storage', storageChanged);
    return () => {
      active = false;
      window.removeEventListener('gamepilot:extensions-changed', validate);
      window.removeEventListener('storage', storageChanged);
    };
  }, [extensionId, panelId, revision, key]);
  if (failure?.key === key)
    return (
      <div role="alert" className="p-2 text-badge text-failed">
        {failure.message}
      </div>
    );
  if (loaded?.key !== key) return null;
  if (loaded.payload.renderer === 'web') {
    return <WebExtensionPanel key={key} extensionId={extensionId} payload={loaded.payload} />;
  }
  return (
    <NativeExtensionPanel key={key} extensionId={extensionId} panelId={panelId} payload={loaded.payload} />
  );
}
