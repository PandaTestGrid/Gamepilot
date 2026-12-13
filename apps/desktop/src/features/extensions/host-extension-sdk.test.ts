import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { callExtension } from '@/lib/rpc/extensions';
import {
  observeExtensionDeviceContext,
  readExtensionDeviceContext,
  type ExtensionDeviceContext,
} from './active-device-context';
import { createHostExtensionSdk } from './host-extension-sdk';
vi.mock('@/lib/rpc/extensions', () => ({ callExtension: vi.fn() }));
vi.mock('./active-device-context', () => ({
  readExtensionDeviceContext: vi.fn(),
  observeExtensionDeviceContext: vi.fn(),
}));
let context: ExtensionDeviceContext;
let update: (value: ExtensionDeviceContext) => void;
const stop = vi.fn();
const disposers: (() => void)[] = [];
function create(permissions = ['storage', 'model.infer', 'vision.read']) {
  const result = createHostExtensionSdk('douzero', permissions);
  disposers.push(result.dispose);
  return result;
}
beforeEach(() => {
  vi.clearAllMocks();
  context = { device: { id: 'host-device', name: 'Host device' } };
  vi.mocked(readExtensionDeviceContext).mockImplementation(() => context);
  vi.mocked(observeExtensionDeviceContext).mockImplementation((listener) => {
    update = listener;
    return stop;
  });
  vi.mocked(callExtension).mockResolvedValue({ result: 'ok' });
});
afterEach(() => {
  disposers.splice(0).forEach((dispose) => dispose());
  vi.useRealTimers();
});

describe('native extension SDK capability boundary', () => {
  it('routes only granted methods with cloned bounded JSON', async () => {
    const { sdk } = create();
    const input = { input: { history: [[3]], hand: [3] } };
    await sdk.invoke('model.infer', input);
    expect(callExtension).toHaveBeenCalledWith('douzero', 'model.infer', input);
    expect(vi.mocked(callExtension).mock.calls[0]![2]).not.toBe(input);
    await sdk.invoke('storage.get');
    await sdk.invoke('storage.set', { value: { test: true } });
    await sdk.invoke('vision.models');
    await sdk.invoke('vision.capture', { deviceId: 'host-device' });
    await sdk.invoke('vision.detect', { deviceId: 'host-device', regions: [] });
    expect(Object.isFrozen(sdk)).toBe(true);
    expect(Object.isFrozen(sdk.context)).toBe(true);
    expect(Object.isFrozen(sdk.context.device)).toBe(true);
  });
  it('rejects arbitrary methods, device enumeration and absent permissions', async () => {
    const { sdk } = create([]);
    await expect(sdk.invoke('storage.get')).rejects.toThrow('permission');
    for (const method of [
      'vision.devices',
      'window.open',
      'device.click',
      'http.fetch',
      '__proto__',
      'toString',
    ]) {
      await expect(sdk.invoke(method)).rejects.toThrow('not allowed');
    }
    expect(callExtension).not.toHaveBeenCalled();
  });
  it('device.tap needs device.input and only targets the current host device', async () => {
    const denied = create(['storage', 'model.infer', 'vision.read']).sdk;
    await expect(denied.invoke('device.tap', { deviceId: 'host-device', x: 0.5, y: 0.5 })).rejects.toThrow('permission');
    const { sdk } = create(['device.input']);
    await expect(sdk.invoke('device.tap', { deviceId: 'other', x: 0.5, y: 0.5 })).rejects.toThrow('current host device');
    expect(callExtension).not.toHaveBeenCalled();
    await sdk.invoke('device.tap', { deviceId: 'host-device', x: 0.5, y: 0.5 });
    expect(callExtension).toHaveBeenCalledWith('douzero', 'device.tap', { deviceId: 'host-device', x: 0.5, y: 0.5 });
  });
  it('rejects malformed/oversized/non-JSON/accessor payloads without executing hooks', async () => {
    const { sdk } = create();
    const getter = vi.fn();
    const accessor = Object.defineProperty({}, 'value', { enumerable: true, get: getter });
    const cyclic: Record<string, unknown> = {};
    cyclic.loop = cyclic;
    for (const params of [
      null,
      [],
      'x',
      { value: Infinity },
      { value: undefined },
      { value: BigInt(1) },
      { value: () => true },
      { value: new Date() },
      accessor,
      cyclic,
      { value: 'x'.repeat(1024 * 1024) },
    ]) {
      await expect(sdk.invoke('storage.set', params as Record<string, unknown>)).rejects.toThrow();
    }
    expect(getter).not.toHaveBeenCalled();
    expect(callExtension).not.toHaveBeenCalled();
  });
  it('binds capture/detect to current authoritative host device including expiry', async () => {
    const { sdk } = create();
    await expect(sdk.invoke('vision.capture', { deviceId: 'other' })).rejects.toThrow('current host device');
    context = { device: { id: 'new', name: 'New' } };
    update(context);
    await expect(sdk.invoke('vision.detect', { deviceId: 'host-device' })).rejects.toThrow(
      'current host device',
    );
    await sdk.invoke('vision.capture', { deviceId: 'new' });
    context = { device: null };
    await expect(sdk.invoke('vision.capture', { deviceId: 'new' })).rejects.toThrow('current host device');
    expect(callExtension).toHaveBeenCalledTimes(1);
  });
  it('revokes in-flight capture when authoritative device changes', async () => {
    let finish: (value: unknown) => void = () => undefined;
    vi.mocked(callExtension).mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const { sdk } = create();
    const call = sdk.invoke('vision.matchTemplates', { deviceId: 'host-device', templates: [], regions: [] });
    const rejection = expect(call).rejects.toThrow('device changed');
    context = { device: { id: 'new', name: 'New' } };
    update(context);
    await rejection;
    finish({ stale: true });
  });
  it('publishes frozen context snapshots and supports unsubscribe/dispose cleanup', () => {
    const { sdk, dispose } = create();
    const listener = vi.fn();
    const unsubscribe = sdk.onContextChanged(listener);
    context = { device: { id: 'new', name: 'New' } };
    update(context);
    expect(listener).toHaveBeenCalledWith({ device: { id: 'new', name: 'New' } });
    expect(sdk.context.device).not.toBe(context.device);
    unsubscribe();
    update({ device: null });
    expect(listener).toHaveBeenCalledTimes(1);
    dispose();
    dispose();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(() => sdk.onContextChanged(listener)).toThrow('disposed');
  });
  describe.each(['vision.detectClassify', 'vision.classify'])('%s', (method) => {
    const params = { deviceId: 'host-device', classifierModel: 'cls-1', boxes: [] };
    it('is routed with vision.read and cloned bounded JSON', async () => {
      const { sdk } = create(['vision.read']);
      await sdk.invoke(method, params);
      expect(callExtension).toHaveBeenCalledWith('douzero', method, params);
      expect(vi.mocked(callExtension).mock.calls[0]![2]).not.toBe(params);
    });
    it('is denied without vision.read, whatever other permissions exist', async () => {
      const { sdk } = create(['storage', 'model.infer', 'device.input']);
      await expect(sdk.invoke(method, params)).rejects.toThrow('permission');
      expect(callExtension).not.toHaveBeenCalled();
    });
    it('is bound to the current host device', async () => {
      const { sdk } = create();
      await expect(sdk.invoke(method, { ...params, deviceId: 'other' })).rejects.toThrow('current host device');
      await expect(sdk.invoke(method, { classifierModel: 'cls-1' })).rejects.toThrow('current host device');
      context = { device: null };
      await expect(sdk.invoke(method, params)).rejects.toThrow('current host device');
      expect(callExtension).not.toHaveBeenCalled();
    });
    it('is revoked when the host device changes mid-call', async () => {
      vi.mocked(callExtension).mockImplementation(() => new Promise(() => undefined));
      const { sdk } = create();
      const rejection = expect(sdk.invoke(method, params)).rejects.toThrow('device changed');
      context = { device: { id: 'new', name: 'New' } };
      update(context);
      await rejection;
    });
  });
  it('rejects in-flight/late calls on disposal and discards late backend completion', async () => {
    let finish: (value: unknown) => void = () => undefined;
    vi.mocked(callExtension).mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const { sdk, dispose } = create();
    const call = sdk.invoke('storage.get');
    const rejection = expect(call).rejects.toThrow('disposed');
    dispose();
    await rejection;
    finish({ late: true });
    await expect(sdk.invoke('storage.get')).rejects.toThrow('disposed');
    expect(callExtension).toHaveBeenCalledTimes(1);
  });
  it('caps concurrency at eight and clears timed-out requests', async () => {
    vi.useFakeTimers();
    vi.mocked(callExtension).mockImplementation(() => new Promise(() => undefined));
    const { sdk } = create();
    const calls = Array.from({ length: 8 }, () => sdk.invoke('storage.get').catch((error) => String(error)));
    await expect(sdk.invoke('storage.get')).rejects.toThrow('concurrency');
    expect(callExtension).toHaveBeenCalledTimes(8);
    await vi.advanceTimersByTimeAsync(60_000);
    expect((await Promise.all(calls)).every((error) => String(error).includes('timed out'))).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    vi.mocked(callExtension).mockResolvedValue({ ok: true });
    await expect(sdk.invoke('storage.get')).resolves.toEqual({ ok: true });
    expect(vi.getTimerCount()).toBe(0);
  });
});
