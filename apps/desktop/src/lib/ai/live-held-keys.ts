/** One engine input owner survives all duplex tools until its last held key is up. */
import { createInputOwner } from '@/lib/input/input-owner';
import { deviceHeldKeys, type HeldKeyOp } from '@/lib/rpc';
import { useDeviceStore } from '@/stores/device.store';
import { useDryRunStore } from '@/stores/dryRun.store';
import { acquireDeviceInput, releaseDeviceInput } from './input-guard';

const TOOLS = new Set(['key_down', 'key_up', 'set_held_keys', 'release_all', 'get_input_state']);
export function isHeldKeyTool(name: string): boolean {
  return TOOLS.has(name);
}

interface Lease {
  deviceId: string;
  owner: string;
  keys: string[];
  heartbeat?: ReturnType<typeof setInterval>;
  checking?: boolean;
}

function command(name: string, json: string): { op: HeldKeyOp; keys: string[] } {
  const args = JSON.parse(json) as { key?: unknown; keys?: unknown };
  const op = name === 'key_down' ? 'down' : name === 'key_up' ? 'up' : 'set';
  const value = op === 'set' ? args?.keys : args?.key;
  if (op === 'set' && Array.isArray(value) && !value.length) return { op, keys: [] };
  const keys: unknown[] = typeof value === 'string' ? value.split(/[+,，\s]+/) : Array.isArray(value) ? value : [];
  if (!keys.length || keys.length > 8 || keys.some((k) => typeof k !== 'string' || !k.trim())) {
    throw new Error('请提供有效的按键名称');
  }
  return { op, keys: (keys as string[]).map((key) => key.trim().toLowerCase()) };
}

export class LiveHeldKeys {
  private lease?: Lease;
  private releasing?: Promise<void>;

  constructor(private readonly lost: (message: string) => void) {}

  get keys(): readonly string[] {
    return this.lease?.keys ?? [];
  }

  get label(): string | null {
    return this.keys.length ? '按住 ' + this.keys.join(' + ').toUpperCase() : null;
  }

  get pendingRelease(): Promise<void> | undefined {
    return this.releasing;
  }

  ownerFor(deviceId: string): string | undefined {
    if (this.lease && this.lease.deviceId !== deviceId) throw new Error('持续按键设备已切换');
    return this.lease?.owner;
  }

  release(): Promise<void> {
    const lease = this.lease;
    if (!lease) return this.releasing ?? Promise.resolve();
    this.lease = undefined;
    clearInterval(lease.heartbeat);
    this.releasing = releaseDeviceInput(lease.deviceId, lease.owner).finally(() => { this.releasing = undefined; });
    return this.releasing;
  }

  private renew(lease: Lease): void {
    if (this.lease !== lease || lease.checking) return;
    lease.checking = true;
    void deviceHeldKeys(lease.deviceId, lease.owner, 'heartbeat', []).catch(() => {
      if (this.lease === lease) this.lost('按键控制已中断');
    }).finally(() => { lease.checking = false; });
  }

  async apply(deviceId: string, name: string, json: string, signal: AbortSignal): Promise<string> {
    if (name === 'get_input_state') return this.label ?? '当前未按住按键';
    if (name === 'release_all') {
      await this.release();
      return '已松开全部按键';
    }
    const { op, keys } = command(name, json);
    const device = useDeviceStore.getState().devices.find((item) => item.id === deviceId);
    if (device?.kind !== 'windows' || device.status !== 'connected') throw new Error('持续按键需要已连接的 Windows 窗口');
    if (useDryRunStore.getState().enabled) return '演练：' + keys.join(' + ');
    if (this.releasing) await this.releasing;
    if (signal.aborted) throw new Error('持续按键已取消');
    if ((op === 'up' || !keys.length) && !this.lease) return '当前未按住按键';
    if (!this.lease) {
      const owner = createInputOwner('agent');
      await acquireDeviceInput(deviceId, owner);
      this.lease = { deviceId, owner, keys: [] };
    }
    const lease = this.lease;
    try {
      if (signal.aborted || deviceId !== lease.deviceId || useDeviceStore.getState().activeId !== deviceId) {
        throw new Error('持续按键已取消');
      }
      const result = await deviceHeldKeys(deviceId, lease.owner, op, keys);
      if (signal.aborted || this.lease !== lease) throw new Error('持续按键已取消');
      lease.keys = result.heldKeys;
      if (!lease.keys.length) await this.release();
      else lease.heartbeat ??= setInterval(() => this.renew(lease), 1000);
      return this.label ?? '已松开全部按键';
    } catch (error) {
      if (this.lease === lease) await this.release();
      throw error;
    }
  }
}
