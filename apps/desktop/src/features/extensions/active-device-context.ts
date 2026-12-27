import { readPaneQuery } from '@/lib/window/windows';
import { useDeviceStore } from '@/stores/device.store';

export interface ExtensionDeviceContext {
  readonly device: {
    readonly id: string;
    readonly name: string;
    readonly kind?: string;
    readonly status?: string;
  } | null;
}

const KEY = 'gamepilot.extension-active-device.v1';
const EVENT = 'gamepilot:extension-active-device';
const MAX_AGE = 15_000;
let publishers = 0;
let stopPublisher: (() => void) | null = null;
let current: ExtensionDeviceContext = { device: null };

function validDevice(value: unknown): ExtensionDeviceContext['device'] {
  if (!value || typeof value !== 'object') return null;
  const device = value as Record<string, unknown>;
  if (typeof device.id !== 'string' || !device.id.trim() || device.id.length > 256 ||
      typeof device.name !== 'string' || device.name.length > 512) return null;
  const result: { id: string; name: string; kind?: string; status?: string } = { id: device.id, name: device.name };
  if (typeof device.kind === 'string' && device.kind.length <= 32) result.kind = device.kind;
  if (typeof device.status === 'string' && device.status.length <= 32) result.status = device.status;
  return result;
}

/** Readers never publish their local store: separate webviews may have empty stores. */
export function readExtensionDeviceContext(): ExtensionDeviceContext {
  if (publishers > 0) return { device: current.device ? { ...current.device } : null };
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw || raw.length > 4096) return { device: null };
    const snapshot: unknown = JSON.parse(raw);
    if (!snapshot || typeof snapshot !== 'object') return { device: null };
    const item = snapshot as Record<string, unknown>;
    if (item.version !== 1 || typeof item.at !== 'number' || !Number.isFinite(item.at) ||
        item.at > Date.now() + 1000 || Date.now() - item.at > MAX_AGE) return { device: null };
    return { device: validDevice(item.device) };
  } catch {
    return { device: null };
  }
}

/** Subscribe to the main-window authority, including expiry after a crash. */
export function observeExtensionDeviceContext(listener: (context: ExtensionDeviceContext) => void): () => void {
  let previous = '';
  const update = (): void => {
    const context = readExtensionDeviceContext();
    const signature = JSON.stringify(context);
    if (signature !== previous) {
      previous = signature;
      listener(context);
    }
  };
  const storage = (event: StorageEvent): void => {
    if (event.key === KEY || event.key === null) update();
  };
  window.addEventListener('storage', storage);
  window.addEventListener(EVENT, update);
  const timer = window.setInterval(update, 1000);
  update();
  return () => {
    window.removeEventListener('storage', storage);
    window.removeEventListener(EVENT, update);
    window.clearInterval(timer);
  };
}

/** Mount in the main App only; pane windows are deliberately denied authority. */
export function publishExtensionDeviceContext(): () => void {
  if (readPaneQuery().pane) return () => undefined;
  publishers += 1;
  if (publishers === 1) {
    const write = (device: ExtensionDeviceContext['device']): void => {
      current = { device };
      try { localStorage.setItem(KEY, JSON.stringify({ version: 1, at: Date.now(), device })); } catch { /* same-window readers still work */ }
      window.dispatchEvent(new Event(EVENT));
    };
    const update = (): void => {
      const state = useDeviceStore.getState();
      const active = state.devices.find((device) => device.id === state.activeId && device.status === 'connected');
      write(active ? validDevice(active) : null);
    };
    const unsubscribe = useDeviceStore.subscribe(update);
    const timer = window.setInterval(update, 5000);
    const clear = (): void => write(null);
    window.addEventListener('pagehide', clear);
    update();
    stopPublisher = () => {
      unsubscribe();
      window.clearInterval(timer);
      window.removeEventListener('pagehide', clear);
      clear();
    };
  }
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    publishers -= 1;
    if (publishers === 0) {
      stopPublisher?.();
      stopPublisher = null;
    }
  };
}
