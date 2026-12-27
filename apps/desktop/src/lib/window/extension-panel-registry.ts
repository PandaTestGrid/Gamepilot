import type { ExtensionViewPayload } from '@/lib/rpc/extensions';
import { extensionPanelKey } from '@/stores/extension-workbench.store';

export interface MountedExtensionPanel {
  readonly payload: ExtensionViewPayload;
  /** Same action path and current state as a real click on the rendered panel. */
  readonly runAction: (action: string, values: Record<string, unknown>) => Promise<ExtensionViewPayload>;
}

type PanelRegistration =
  | { readonly panel: MountedExtensionPanel }
  | { readonly failed: true; readonly message?: string; readonly retry?: () => void };
const mounted = new Map<string, PanelRegistration>();
const listeners = new Map<string, Set<() => void>>();

export function registerExtensionPanel(id: string, view: string, registration: PanelRegistration): () => void {
  const key = extensionPanelKey(id, view);
  mounted.set(key, registration);
  listeners.get(key)?.forEach((listener) => listener());
  return () => {
    if (mounted.get(key) === registration) mounted.delete(key);
  };
}

export function getMountedExtensionPanel(id: string, view: string): MountedExtensionPanel | undefined {
  const registration = mounted.get(extensionPanelKey(id, view));
  return registration && 'panel' in registration ? registration.panel : undefined;
}

export function waitForMountedExtensionPanel(
  id: string,
  view: string,
  signal?: AbortSignal,
  matches: (panel: MountedExtensionPanel) => boolean = () => true,
): Promise<MountedExtensionPanel> {
  const key = extensionPanelKey(id, view);
  if (signal?.aborted) return Promise.reject(new Error('插件操作已取消'));
  return new Promise((resolve, reject) => {
    const subscribers = listeners.get(key) ?? new Set<() => void>();
    listeners.set(key, subscribers);
    let retried = false;
    const cleanup = (): void => {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
      subscribers.delete(check);
      if (!subscribers.size) listeners.delete(key);
    };
    const abort = (): void => { cleanup(); reject(new Error('插件操作已取消')); };
    const check = (): void => {
      const registration = mounted.get(key);
      if (!registration) return;
      if ('panel' in registration) {
        if (!matches(registration.panel)) return;
        cleanup();
        resolve(registration.panel);
        return;
      }
      // A panel can still carry the error from an older action/version; ask it to reload once instead of failing instantly.
      if (!retried && registration.retry) {
        retried = true;
        registration.retry();
        return;
      }
      cleanup();
      reject(new Error(registration.message ? `插件面板加载或更新失败：${registration.message}` : '插件面板加载或更新失败，详情见面板'));
    };
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error('插件面板未在当前窗口完成加载'));
    }, 10_000);
    subscribers.add(check);
    signal?.addEventListener('abort', abort, { once: true });
    check();
  });
}
