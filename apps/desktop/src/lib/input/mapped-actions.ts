import { rpc } from '@/lib/rpc/transport';
import type { GameProfile } from '@/stores/gameProfile.store';
import { createInputOwner } from './input-owner';

export interface MappingBlocked { readonly accepted: false; readonly reason: 'camera_busy'; readonly message: string }

/** Ordered owner-scoped mapping actions shared by manual and automatic controls. */
export function createMappedActions(
  deviceId: string,
  profile: GameProfile,
  initialOwner = createInputOwner(),
) {
  let owner = initialOwner;
  let generation = 0;
  let disposed = false;
  let queue: Promise<unknown> = Promise.resolve();
  let closing: Promise<void> | null = null;
  const held = new Set<string>();
  const enqueue = (method: string, params: Record<string, unknown>, epoch = generation) => {
    const requestOwner = owner;
    const result = queue.then(async () => {
      if (epoch !== generation || disposed) return false;
      try {
        const response = await rpc<{ accepted?: boolean; reason?: string; message?: string } | undefined>(method, { deviceId, owner: requestOwner, ...params });
        if (method === 'mapping.action' && params.phase === 'down' && response?.accepted === false) {
          held.delete(String(params.key));
          return { accepted: false as const, reason: 'camera_busy' as const, message: response.message ?? '镜头正由目标监控自动校正，停止监控后可手动控制' };
        }
        return true;
      }
      catch (error) {
        held.clear(); generation++;
        try { await rpc('mapping.release', { deviceId, owner: requestOwner }); } catch { disposed = true; }
        throw error;
      }
    });
    queue = result.catch(() => undefined);
    return result;
  };
  return {
    async down(key: string): Promise<MappingBlocked | void> {
      if (disposed || held.has(key)) return;
      held.add(key);
      const result = await enqueue('mapping.action', { profile, key, phase: 'down' });
      return typeof result === 'object' ? result : undefined;
    },
    async up(key: string) {
      if (!held.delete(key) || disposed) return;
      await enqueue('mapping.action', { profile, key, phase: 'up' });
    },
    async heartbeat() { if (held.size && !disposed) await enqueue('mapping.heartbeat', {}); },
    async release() {
      generation++; held.clear();
      const old = owner; owner = createInputOwner(owner.startsWith('agent:') ? 'agent' : 'manual');
      const release = queue.then(() => rpc('mapping.release', { deviceId, owner: old }));
      queue = release.catch(() => undefined);
      try { await release; } catch (error) { disposed = true; throw error; }
    },
    async dispose() {
      if (closing) return closing;
      disposed = true; generation++; held.clear();
      const requestOwner = owner;
      closing = queue.then(async () => { await rpc('mapping.release', { deviceId, owner: requestOwner }); });
      queue = closing.catch(() => undefined);
      try { await closing; } catch (error) { closing = null; throw error; }
    },
  };
}
