import { callExtension } from '@/lib/rpc/extensions';
import {
  observeExtensionDeviceContext,
  readExtensionDeviceContext,
  type ExtensionDeviceContext,
} from './active-device-context';

export interface HostExtensionSdk {
  readonly context: ExtensionDeviceContext;
  invoke(method: string, params?: Record<string, unknown>): Promise<unknown>;
  onContextChanged(listener: (context: ExtensionDeviceContext) => void): () => void;
}
const METHODS: Readonly<Record<string, string>> = Object.freeze({
  'storage.get': 'storage',
  'storage.set': 'storage',
  'model.infer': 'model.infer',
  'vision.models': 'vision.read',
  'vision.capture': 'vision.read',
  'vision.detect': 'vision.read',
  'vision.matchTemplates': 'vision.read',
  'vision.detectClassify': 'vision.read',
  'vision.classify': 'vision.read',
  'vision.chess': 'vision.read',
  'vision.gomoku': 'vision.read',
  'vision.go': 'vision.read',
  'device.tap': 'device.input',
  'perf.capabilities': 'perf.read',
  'perf.devices': 'perf.read',
  'perf.apps': 'perf.read',
  'perf.processes': 'perf.read',
  'perf.metrics': 'perf.read',
  'perf.job': 'perf.read',
  'perf.poll': 'perf.read',
  'perf.sessions': 'perf.read',
  'perf.start': 'perf.control',
  'perf.cancel': 'perf.control',
  'perf.stop': 'perf.control',
  'perf.export': 'perf.control',
});
/** 这些方法都作用在设备上：必须和宿主当前设备一致，设备切换时在途调用立即作废。 */
const DEVICE_BOUND: ReadonlySet<string> = new Set([
  'vision.capture',
  'vision.detect',
  'vision.matchTemplates',
  'vision.detectClassify',
  'vision.classify',
  'vision.chess',
  'vision.gomoku',
  'vision.go',
  'device.tap',
]);
const MAX_BYTES = 1024 * 1024;
const TIMEOUT_MS = 60_000;
function snapshot(value: ExtensionDeviceContext): ExtensionDeviceContext {
  return Object.freeze({
    device: value.device ? Object.freeze({ id: value.device.id, name: value.device.name }) : null,
  });
}
function payload(value: unknown): Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    throw Error('Extension params must be a plain JSON object');
  }
  // Reject lossy JSON and executable/accessor objects rather than invoking hooks.
  const seen = new Set<object>();
  const check = (item: unknown, depth: number): void => {
    if (depth > 64) throw Error('Extension params nesting exceeds limit');
    if (item === null || typeof item === 'string' || typeof item === 'boolean') return;
    if (typeof item === 'number' && Number.isFinite(item)) return;
    if (!item || typeof item !== 'object') throw Error('Extension params must contain JSON values only');
    if (seen.has(item)) throw Error('Extension params contain a cycle');
    if (!Array.isArray(item) && Object.getPrototypeOf(item) !== Object.prototype)
      throw Error('Extension params must contain plain objects');
    seen.add(item);
    for (const key of Reflect.ownKeys(item)) {
      if (Array.isArray(item) && key === 'length') continue;
      if (typeof key !== 'string') throw Error('Extension params cannot contain symbol keys');
      const descriptor = Object.getOwnPropertyDescriptor(item, key)!;
      if (!('value' in descriptor) || !descriptor.enumerable)
        throw Error('Extension params cannot contain accessors');
      check(descriptor.value, depth + 1);
    }
    seen.delete(item);
  };
  check(value, 0);
  const json = JSON.stringify(value);
  if (new TextEncoder().encode(json).byteLength > MAX_BYTES) throw Error('Extension params exceed 1 MiB');
  return JSON.parse(json) as Record<string, unknown>;
}

/** Restricted native-view SDK. Installed extension code is never executed by this bridge. */
export function createHostExtensionSdk(
  extensionId: string,
  permissions: readonly string[],
): { sdk: HostExtensionSdk; dispose: () => void } {
  if (typeof extensionId !== 'string' || !extensionId.trim() || extensionId.length > 256)
    throw Error('Invalid extension ID');
  const grants = new Set(permissions);
  const listeners = new Set<(context: ExtensionDeviceContext) => void>();
  const pending = new Map<
    number,
    { reject: (error: Error) => void; timer: ReturnType<typeof setTimeout>; deviceId?: string }
  >();
  let disposed = false;
  let sequence = 0;
  let context = snapshot(readExtensionDeviceContext());
  const stop = observeExtensionDeviceContext((value) => {
    if (disposed) return;
    context = snapshot(value);
    for (const [id, item] of pending) {
      if (item.deviceId !== undefined && item.deviceId !== context.device?.id) {
        clearTimeout(item.timer);
        pending.delete(id);
        item.reject(new Error('Host capture device changed'));
      }
    }
    for (const listener of listeners) {
      try {
        listener(context);
      } catch {
        /* Consumer errors cannot break authority updates. */
      }
    }
  });
  const sdk: HostExtensionSdk = Object.freeze({
    get context() {
      return context;
    },
    async invoke(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
      if (disposed) throw Error('Extension SDK has been disposed');
      if (typeof method !== 'string' || !Object.hasOwn(METHODS, method))
        throw Error('Extension method is not allowed');
      if (!grants.has(METHODS[method]!)) throw Error('Extension permission denied');
      const data = payload(params);
      if (DEVICE_BOUND.has(method)) {
        context = snapshot(readExtensionDeviceContext());
        if (!context.device || data.deviceId !== context.device.id)
          throw Error('Capture device must match the current host device');
      }
      if (pending.size >= 8) throw Error('Extension concurrency limit reached');
      const id = ++sequence;
      return new Promise((resolve, reject) => {
        const settle = (error: unknown, value?: unknown): void => {
          const item = pending.get(id);
          if (!item) return;
          clearTimeout(item.timer);
          pending.delete(id);
          if (error)
            reject(
              error instanceof Error
                ? error
                : new Error(typeof error === 'string' ? error : 'Extension call failed'),
            );
          else resolve(value);
        };
        const timer = setTimeout(() => settle(new Error('Extension call timed out')), TIMEOUT_MS);
        const deviceId = DEVICE_BOUND.has(method) ? String(data.deviceId) : undefined;
        pending.set(id, { reject, timer, deviceId });
        try {
          void callExtension(extensionId, method, data).then(
            (value) => settle(null, value),
            (error) => settle(error),
          );
        } catch (error) {
          settle(error);
        }
      });
    },
    onContextChanged(listener: (value: ExtensionDeviceContext) => void): () => void {
      if (disposed) throw Error('Extension SDK has been disposed');
      if (typeof listener !== 'function') throw Error('Context listener must be a function');
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  });
  return {
    sdk,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      stop();
      listeners.clear();
      for (const item of pending.values()) {
        clearTimeout(item.timer);
        item.reject(new Error('Extension SDK has been disposed'));
      }
      pending.clear();
    },
  };
}
