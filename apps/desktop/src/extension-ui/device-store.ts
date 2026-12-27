import { useSyncExternalStore } from 'react';

interface DeviceLike {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly status: string;
  readonly uri: string;
  readonly resolution: null;
  readonly fps: number;
}

function snapshot(): { activeId: string; devices: DeviceLike[] } {
  const context = (window as unknown as {
    gamepilot?: { context?: { device?: { id: string; name: string; kind?: string; status?: string } | null } };
  }).gamepilot?.context;
  const device = context?.device;
  if (!device) return { activeId: '', devices: [] };
  return {
    activeId: device.id,
    devices: [{
      id: device.id,
      name: device.name,
      kind: device.kind ?? 'android',
      status: device.status ?? 'connected',
      uri: '',
      resolution: null,
      fps: 0,
    }],
  };
}

let cached = snapshot();
let cachedJson = JSON.stringify(cached);
function getSnapshot(): { activeId: string; devices: DeviceLike[] } {
  const next = snapshot();
  const json = JSON.stringify(next);
  if (json !== cachedJson) {
    cachedJson = json;
    cached = next;
  }
  return cached;
}

function subscribe(listener: () => void): () => void {
  const bridge = (window as unknown as { gamepilot?: { onContextChanged?: (fn: () => void) => () => void } }).gamepilot;
  return bridge?.onContextChanged ? bridge.onContextChanged(listener) : () => undefined;
}

export function useDeviceStore<T>(selector: (state: { activeId: string; devices: DeviceLike[] }) => T): T {
  return selector(useSyncExternalStore(subscribe, getSnapshot));
}
