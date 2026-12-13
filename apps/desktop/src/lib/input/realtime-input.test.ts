import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createRealtimeInput } from './realtime-input';
import { rpc } from '@/lib/rpc/transport';
import { useSessionStore } from '@/stores/session.store';
vi.mock('@/lib/rpc/transport', () => ({ rpc: vi.fn(() => Promise.resolve({ ok: true })) }));
const mocked = vi.mocked(rpc);
beforeEach(() => {
  mocked.mockReset().mockResolvedValue({ ok: true });
  useSessionStore.setState({ error: null });
});
describe('owner scoped realtime input', () => {
  it('serializes events and uses a unique UUID owner per client', async () => {
    const input = createRealtimeInput('android:a');
    expect(input.owner).toMatch(/^manual:[0-9a-f-]{36}$/);
    expect(createRealtimeInput('android:a').owner).not.toBe(input.owner);
    const a = input.send({ type: 'key', phase: 'down', keycode: 29 });
    const b = input.send({ type: 'key', phase: 'up', keycode: 29 });
    await Promise.all([a, b]);
    expect(mocked.mock.calls.map((c) => c[1])).toEqual([
      { deviceId: 'android:a', owner: input.owner, event: { type: 'key', phase: 'down', keycode: 29 } },
      { deviceId: 'android:a', owner: input.owner, event: { type: 'key', phase: 'up', keycode: 29 } },
    ]);
  });
  it('disposal cancels unsent events and sends exactly one release after in-flight work', async () => {
    let resolve!: (value: unknown) => void;
    mocked.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    const input = createRealtimeInput('android:a');
    const down = input.send({ type: 'key', phase: 'down', keycode: 29 });
    await Promise.resolve();
    const move = input.send({ type: 'text', text: 'stale' });
    const done = input.dispose();
    expect(input.dispose()).toBe(done);
    resolve({ ok: true });
    await Promise.all([down, move, done]);
    expect(mocked).toHaveBeenCalledTimes(2);
    expect(mocked.mock.calls[1]?.[1]).toMatchObject({ event: { type: 'release' } });
    expect(await input.send({ type: 'text', text: 'late' })).toBe(false);
  });
  it('release cancels pending moves but keeps the owner reusable', async () => {
    const input = createRealtimeInput('android:a');
    const stale = input.send({ type: 'touch', phase: 'move', pointerId: 0, x: 0.5, y: 0.5 });
    await input.release();
    expect(await stale).toBe(false);
    expect(mocked).toHaveBeenCalledTimes(1);
    expect(mocked.mock.calls[0]?.[1]).toMatchObject({ event: { type: 'release' } });
    expect(await input.send({ type: 'text', text: 'next' })).toBe(true);
  });
  it('failed down cancels queued move/up and releases the owner', async () => {
    mocked.mockRejectedValueOnce(new Error('down failed'));
    const input = createRealtimeInput('android:a');
    const down = input.send({ type: 'touch', phase: 'down', pointerId: 0, x: 0.5, y: 0.5 });
    const move = input.send({ type: 'touch', phase: 'move', pointerId: 0, x: 0.6, y: 0.5 });
    const up = input.send({ type: 'touch', phase: 'up', pointerId: 0, x: 0.6, y: 0.5 });
    expect(await Promise.all([down, move, up])).toEqual([false, false, false]);
    expect(mocked.mock.calls.map((call) => call[1])).toEqual([
      { deviceId: 'android:a', owner: input.owner, event: { type: 'touch', phase: 'down', pointerId: 0, x: 0.5, y: 0.5 } },
      { deviceId: 'android:a', owner: input.owner, event: { type: 'release' } },
    ]);
    expect(useSessionStore.getState().error).toContain('down failed');
    expect(await input.send({ type: 'touch', phase: 'move', pointerId: 0, x: 0.7, y: 0.5 })).toBe(false);
    expect(await input.send({ type: 'touch', phase: 'down', pointerId: 0, x: 0.5, y: 0.5 })).toBe(true);
  });
  it('reports scrcpy errors without poisoning later cleanup', async () => {
    mocked.mockRejectedValueOnce(new Error('socket closed'));
    const input = createRealtimeInput('android:a');
    expect(await input.send({ type: 'text', text: ' ' })).toBe(false);
    expect(useSessionStore.getState().error).toContain('socket closed');
    expect(await input.dispose()).toBe(true);
  });
});
