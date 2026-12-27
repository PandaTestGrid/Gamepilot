import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { observeExtensionDeviceContext, publishExtensionDeviceContext, readExtensionDeviceContext } from './active-device-context';
import { readPaneQuery } from '@/lib/window/windows';
import { useDeviceStore } from '@/stores/device.store';
import type { DeviceRuntime } from '@/types';

vi.mock('@/lib/window/windows', () => ({ readPaneQuery: vi.fn(() => ({ pane: null })) }));
const KEY = 'gamepilot.extension-active-device.v1';
const cleanups: Array<() => void> = [];
const device = (id: string, status: DeviceRuntime['status'] = 'connected'): DeviceRuntime => ({
  id, name: `Device ${id}`, status, kind: 'android', uri: `android:${id}`, resolution: [100, 100], fps: 0,
});

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  useDeviceStore.setState({ activeId: '', devices: [] });
  vi.mocked(readPaneQuery).mockReturnValue({ pane: null } as ReturnType<typeof readPaneQuery>);
});
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.useRealTimers();
});

it('publishes only the selected connected device and follows switches and disconnects', () => {
  const listener = vi.fn();
  cleanups.push(observeExtensionDeviceContext(listener));
  useDeviceStore.setState({ activeId: 'a', devices: [device('a'), device('b')] });
  const stop = publishExtensionDeviceContext();
  cleanups.push(stop);
  expect(readExtensionDeviceContext()).toEqual({
    device: { id: 'a', name: 'Device a', kind: 'android', status: 'connected' },
  });
  useDeviceStore.setState({ activeId: 'b' });
  expect(listener).toHaveBeenLastCalledWith({
    device: { id: 'b', name: 'Device b', kind: 'android', status: 'connected' },
  });
  useDeviceStore.setState({ devices: [device('a'), device('b', 'discovered')] });
  expect(readExtensionDeviceContext()).toEqual({ device: null });
  stop();
  expect(JSON.parse(localStorage.getItem(KEY)!)).toMatchObject({ device: null });
});

it('pane readers cannot replace main authority with their blank local store', () => {
  localStorage.setItem(KEY, JSON.stringify({ version: 1, at: Date.now(), device: { id: 'main', name: 'Main' } }));
  vi.mocked(readPaneQuery).mockReturnValue({ pane: 'extension' } as ReturnType<typeof readPaneQuery>);
  cleanups.push(publishExtensionDeviceContext());
  expect(readExtensionDeviceContext()).toEqual({ device: { id: 'main', name: 'Main' } });
  useDeviceStore.setState({ activeId: 'wrong', devices: [device('wrong')] });
  expect(readExtensionDeviceContext().device?.id).toBe('main');
});

it('observes cross-window storage changes and expires stale main snapshots', () => {
  const listener = vi.fn();
  cleanups.push(observeExtensionDeviceContext(listener));
  localStorage.setItem(KEY, JSON.stringify({ version: 1, at: Date.now(), device: { id: 'main', name: 'Main' } }));
  window.dispatchEvent(new StorageEvent('storage', { key: KEY }));
  expect(listener).toHaveBeenLastCalledWith({ device: { id: 'main', name: 'Main' } });
  vi.advanceTimersByTime(16_000);
  expect(listener).toHaveBeenLastCalledWith({ device: null });
});

it.each(['bad json', 'null', '[]', '{"version":2}', '{"version":1,"at":0,"device":{"id":"a","name":"A"}}'])(
  'rejects malformed or stale authority %s', (raw) => {
    localStorage.setItem(KEY, raw);
    expect(readExtensionDeviceContext()).toEqual({ device: null });
  },
);

it('heartbeat keeps a live main snapshot current and cleanup is reference counted', () => {
  useDeviceStore.setState({ activeId: 'a', devices: [device('a')] });
  const first = publishExtensionDeviceContext();
  const second = publishExtensionDeviceContext();
  cleanups.push(first, second);
  const before = (JSON.parse(localStorage.getItem(KEY)!) as { at: number }).at;
  vi.advanceTimersByTime(20_000);
  expect((JSON.parse(localStorage.getItem(KEY)!) as { at: number }).at).toBeGreaterThan(before);
  first();
  expect(readExtensionDeviceContext().device?.id).toBe('a');
  second();
  expect(readExtensionDeviceContext()).toEqual({ device: null });
});
