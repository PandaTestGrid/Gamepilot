/** Owner-scoped scrcpy input. Every event is ordered; disposal cancels unsent input. */
import { rpc } from '@/lib/rpc/transport';
import { useSessionStore } from '@/stores/session.store';
import { createInputOwner } from './input-owner';

export type RealtimeInputEvent =
  | { type: 'touch'; phase: 'down' | 'move' | 'up'; pointerId: number; x: number; y: number }
  | { type: 'key'; phase: 'down' | 'up'; keycode: number; repeat?: number; metastate?: number }
  | { type: 'scroll'; x: number; y: number; hscroll: number; vscroll: number; buttons?: number }
  | { type: 'text'; text: string }
  | { type: 'release' };

export interface RealtimeInput {
  readonly owner: string;
  readonly send: (event: RealtimeInputEvent) => Promise<boolean>;
  readonly release: () => Promise<boolean>;
  readonly dispose: () => Promise<boolean>;
}

export function createRealtimeInput(deviceId: string, owner = createInputOwner()): RealtimeInput {
  let disposed = false;
  let generation = 0;
  let queue = Promise.resolve(true);
  let closing: Promise<boolean> | null = null;
  const touches = new Set<number>();
  const keys = new Set<number>();
  const enqueue = (event: RealtimeInputEvent, force = false): Promise<boolean> => {
    const epoch = generation;
    queue = queue.then(async () => {
      if (!force && (disposed || epoch !== generation)) return false;
      // A failed DOWN/release must not be followed by orphan MOVE/UP events.
      if (event.type === 'touch' && event.phase !== 'down' && !touches.has(event.pointerId)) return false;
      if (event.type === 'key' && event.phase === 'up' && !keys.has(event.keycode)) return false;
      try {
        await rpc('device.input', { deviceId, owner, event });
        if (event.type === 'touch') {
          if (event.phase === 'down') touches.add(event.pointerId);
          if (event.phase === 'up') touches.delete(event.pointerId);
        }
        if (event.type === 'key') {
          if (event.phase === 'down') keys.add(event.keycode);
          else keys.delete(event.keycode);
        }
        if (event.type === 'release') { touches.clear(); keys.clear(); }
        return true;
      } catch (error) {
        generation += 1;
        touches.clear();
        keys.clear();
        useSessionStore.setState({ error: `scrcpy 实时输入失败：${String(error)}` });
        // A failed write can still have reached the device. Release only our owner
        // before permitting a fresh gesture; never retry MOVE as an implicit DOWN.
        try { await rpc('device.input', { deviceId, owner, event: { type: 'release' } }); }
        catch { disposed = true; }
        return false;
      }
    });
    return queue;
  };
  return {
    owner,
    send: (event) => (disposed ? Promise.resolve(false) : enqueue(event)),
    release: () => {
      generation += 1;
      return enqueue({ type: 'release' }, true);
    },
    dispose: () => {
      disposed = true;
      closing ??= enqueue({ type: 'release' }, true);
      return closing;
    },
  };
}
