import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { messageOf } from '@/lib/errors';
import { listExtensions, loadExtensionView, runExtensionAction, type ExtensionViewPayload } from '@/lib/rpc/extensions';
import { onExtensionChange } from '@/lib/window/extension-events';
import { registerExtensionPanel } from '@/lib/window/extension-panel-registry';

interface PanelSnapshot {
  readonly key: string;
  readonly generation: number;
  readonly payload: ExtensionViewPayload;
}

/** One mounted panel owns both its displayed state and its action pipeline. */
export function useExtensionPanel(extensionId: string, panelId: string, registerForAgent: boolean) {
  const [revision, setRevision] = useState(0);
  const key = `${extensionId}/${panelId}/${revision}`;
  const [loaded, setLoaded] = useState<PanelSnapshot | null>(null);
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  const current = useRef<PanelSnapshot | null>(null);
  const pending = useRef<PanelSnapshot | null>(null);

  useEffect(() => {
    let active = true;
    const request = ++generation.current;
    void loadExtensionView(extensionId, panelId)
      .then((payload) => {
        if (!active || request !== generation.current) return;
        const snapshot = { key, generation: request, payload };
        current.current = snapshot;
        setLoaded(snapshot);
        setFailure(null);
      })
      .catch((cause: unknown) => {
        if (active && request === generation.current) setFailure({ key, message: messageOf(cause) });
      });
    const validate = (): void => {
      const validation = ++generation.current;
      current.current = null;
      setLoaded(null);
      void listExtensions()
        .then((result) => {
          if (!active || validation !== generation.current) return;
          if (!result.extensions.some((item) => item.id === extensionId && item.enabled && item.installed)) {
            setFailure({ key, message: '扩展已禁用或卸载' });
          } else {
            setFailure(null);
            setRevision((value) => value + 1);
          }
        })
        .catch(() => {
          if (active && validation === generation.current) setFailure({ key, message: '扩展不可用' });
        });
    };
    const unsubscribe = onExtensionChange(validate);
    return () => {
      active = false;
      unsubscribe();
    };
  }, [extensionId, panelId, key]);

  const run = useCallback(async (
    expected: PanelSnapshot,
    action: string,
    values: Record<string, unknown>,
  ): Promise<ExtensionViewPayload> => {
    if (current.current !== expected || generation.current !== expected.generation) {
      throw new Error('插件面板已变化，请重新检查');
    }
    if (expected.payload.kind === 'web') throw new Error('网页插件不支持宿主按钮测试');
    if (pending.current) throw new Error('插件正在处理另一项操作');
    pending.current = expected;
    setBusy(true);
    try {
      const payload = await runExtensionAction(extensionId, panelId, action, values, expected.payload.state);
      if (current.current !== expected || generation.current !== expected.generation) {
        throw new Error('操作已发出，但面板已变化，无法确认显示结果');
      }
      const snapshot = { ...expected, payload };
      current.current = snapshot;
      setLoaded(snapshot);
      setFailure(null);
      return payload;
    } catch (cause) {
      if (current.current === expected && generation.current === expected.generation) {
        // An action can fail on a missing prerequisite. Keep the last good
        // snapshot so the user or the agent can supply it and retry.
        setFailure({ key: expected.key, message: messageOf(cause) });
      }
      throw cause;
    } finally {
      pending.current = null;
      setBusy(false);
    }
  }, [extensionId, panelId]);

  const snapshot = loaded?.key === key ? loaded : null;
  const error = failure?.key === key ? failure.message : null;
  useLayoutEffect(() => {
    if (!registerForAgent) return;
    if (!snapshot && error !== null) return registerExtensionPanel(extensionId, panelId, {
      failed: true,
      message: error,
      retry: () => {
        setFailure(null);
        setRevision((value) => value + 1);
      },
    });
    if (!snapshot) return;
    return registerExtensionPanel(extensionId, panelId, {
      panel: {
        payload: snapshot.payload,
        runAction: (action, values) => run(snapshot, action, values),
      },
    });
  }, [extensionId, panelId, snapshot, error, run, registerForAgent]);

  // Clear ownership before a pending RPC can update a detached view.
  useLayoutEffect(() => () => { current.current = null; }, [extensionId, panelId]);

  return {
    payload: snapshot?.payload,
    error,
    busy,
    onAction: (action: string, values: Record<string, unknown>): void => {
      if (!snapshot || busy) return;
      void run(snapshot, action, values).catch(() => undefined);
    },
  };
}
