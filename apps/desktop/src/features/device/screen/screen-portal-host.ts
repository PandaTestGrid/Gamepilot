import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

interface HostRegistration {
  deviceId: string;
  element: HTMLDivElement;
}

/** No global HTMLElement/observer instanceof checks: hosts may belong to another window. */
function isVisibleHost(element: HTMLDivElement): boolean {
  if (!element.isConnected || element.getClientRects().length === 0) return false;
  const box = element.getBoundingClientRect();
  if (box.width <= 0 || box.height <= 0) return false;
  const view = element.ownerDocument.defaultView;
  if (!view) return false;
  for (let node: Element | null = element; node; node = node.parentElement) {
    const style = view.getComputedStyle(node);
    if (node.hasAttribute('hidden') || style.display === 'none' ||
        style.visibility === 'hidden' || style.visibility === 'collapse' || style.contentVisibility === 'hidden') {
      return false;
    }
  }
  return true;
}

/** Per-module/window registry; never shares DOM nodes through cross-window application state. */
export function createScreenPortalHostRegistry() {
  const registrations: HostRegistration[] = [];
  const selected = new Map<string, HTMLDivElement>();
  const listeners = new Set<() => void>();

  const refresh = (): void => {
    const next = new Map<string, HTMLDivElement>();
    for (const { deviceId, element } of registrations) {
      if (isVisibleHost(element)) next.set(deviceId, element);
    }
    if (next.size === selected.size && [...next].every(([id, node]) => selected.get(id) === node)) return;
    selected.clear();
    for (const [id, node] of next) selected.set(id, node);
    for (const listener of listeners) listener();
  };

  return {
    /** Last visible registration wins. Cleanup removes this token, not another owner's element. */
    register(this: void, deviceId: string, element: HTMLDivElement): () => void {
      const registration = { deviceId, element };
      registrations.push(registration);
      const view = element.ownerDocument.defaultView;
      const resize = view?.ResizeObserver ? new view.ResizeObserver(refresh) : null;
      resize?.observe(element);
      // Ancestor class/style/hidden changes can hide a mounted grid without unmounting it.
      const mutation = view?.MutationObserver ? new view.MutationObserver(refresh) : null;
      mutation?.observe(element.ownerDocument.documentElement, {
        subtree: true,
        attributes: true,
        attributeFilter: ['class', 'style', 'hidden'],
        childList: true,
      });
      view?.addEventListener('resize', refresh);
      refresh();
      let disposed = false;
      return () => {
        if (disposed) return;
        disposed = true;
        resize?.disconnect();
        mutation?.disconnect();
        view?.removeEventListener('resize', refresh);
        const index = registrations.indexOf(registration);
        if (index !== -1) registrations.splice(index, 1);
        refresh();
      };
    },
    getHost(deviceId: string | null | undefined): HTMLDivElement | null {
      return deviceId ? selected.get(deviceId) ?? null : null;
    },
    subscribe(this: void, listener: () => void): () => void {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

const registry = createScreenPortalHostRegistry();
export const registerScreenPortalHost = registry.register;
const getServerSnapshot = (): null => null;

/** Full viewport portal destination; consumers fit their own image and opt into pointer events. */
export function useScreenPortalHost(deviceId: string | null | undefined): HTMLDivElement | null {
  const getSnapshot = useCallback(() => registry.getHost(deviceId), [deviceId]);
  return useSyncExternalStore(registry.subscribe, getSnapshot, getServerSnapshot);
}

/** Callback-ref identity stays stable; changing devices replaces the exact registration in an effect. */
export function useScreenPortalHostRef(deviceId: string): (element: HTMLDivElement | null) => void {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    if (element) return registerScreenPortalHost(deviceId, element);
  }, [deviceId, element]);
  return setElement;
}
