/** Generic Windows native keyboard event plan: callers choose arbitrary down/up timing. */
import { deviceKeyboard, releaseAgentControl, type DeviceKeyboardEvent } from '@/lib/rpc';
import { useDeviceStore } from '@/stores/device.store';

interface Options {
  readonly owner?: string;
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object`);
  return value as Record<string, unknown>;
}

export async function runWindowsKeyboardControl(
  args: Record<string, unknown>,
  signal?: AbortSignal,
  options: Options = {},
): Promise<string> {
  const outer = record(args, 'args');
  if (Object.keys(outer).some((key) => !['mode', 'events'].includes(key))) {
    throw new Error('Unknown keyboard_control field');
  }
  if (outer.mode !== 'native') throw new Error('Windows keyboard_control 仅支持 mode=native');
  if (!Array.isArray(outer.events) || outer.events.length < 1 || outer.events.length > 100) {
    throw new Error('events must contain 1..100 items');
  }
  if (signal?.aborted) throw new Error('keyboard_control cancelled');

  let previousAt = 0;
  const events: DeviceKeyboardEvent[] = [];
  for (const raw of outer.events) {
    const item = record(raw, 'event');
    if (Object.keys(item).some((key) => !['atMs', 'phase', 'key', 'keycode'].includes(key))) {
      throw new Error('Unknown keyboard_control event field');
    }
    const atMs = item.atMs;
    if (typeof atMs !== 'number' || !Number.isInteger(atMs) || atMs < previousAt || atMs > 10_000) {
      throw new Error('atMs must be a nondecreasing integer in 0..10000');
    }
    const phase = item.phase;
    if (phase !== 'down' && phase !== 'up') throw new Error('phase must be down or up');
    const hasKey = typeof item.key === 'string' && item.key.trim().length > 0;
    const hasCode = typeof item.keycode === 'number' && Number.isInteger(item.keycode) && item.keycode >= 0;
    if (hasKey === hasCode) throw new Error('Each event requires exactly one valid key or native keycode');
    events.push(
      hasKey
        ? { atMs, phase, key: String(item.key).trim() }
        : { atMs, phase, keycode: Number(item.keycode) },
    );
    previousAt = atMs;
  }

  const deviceId = useDeviceStore.getState().activeId;
  const device = useDeviceStore.getState().devices.find((item) => item.id === deviceId);
  if (!deviceId || device?.kind !== 'windows') throw new Error('当前设备不是 Windows 窗口');

  const abort = (): void => {
    if (options.owner) void releaseAgentControl(deviceId, options.owner).catch(() => undefined);
  };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    await deviceKeyboard(deviceId, events, options.owner);
  } finally {
    signal?.removeEventListener('abort', abort);
  }
  return JSON.stringify({ mode: 'native', device: deviceId, eventsExecuted: events.length });
}
