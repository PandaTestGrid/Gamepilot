import { useEffect, useRef, useState, type ReactNode } from 'react';
import { listExtensions, loadExtensionPanel, type ExtensionPanelPayload } from '@/lib/rpc/extensions';
import { NativeExtensionPanel } from './NativeExtensionPanel';
import { messageOf } from '@/lib/errors';

/** Loads only registered host-rendered panels. Legacy webpage panels are intentionally unsupported. */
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
        if (payload.renderer !== 'host') {
          setFailure({ key, message: '此扩展使用旧网页面板，请更新为宿主面板' });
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
  return (
    <NativeExtensionPanel key={key} extensionId={extensionId} panelId={panelId} payload={loaded.payload} />
  );
}
