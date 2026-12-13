import { beforeEach, describe, expect, it, vi } from 'vitest';
import { executeToolCall, type ToolCall } from './agent-tools';
import { rpc } from '@/lib/rpc/transport';
import { useDeviceStore } from '@/stores/device.store';
import { useGameProfileStore } from '@/stores/gameProfile.store';
import { useKeyboardMapStore } from '@/stores/keyboardMap.store';
import { useUiStore } from '@/stores/ui.store';
vi.mock('@/lib/rpc/transport', () => ({ rpc: vi.fn(() => Promise.resolve({ ok: true })) }));
const call = (name: string, args: unknown): ToolCall => ({
  id: 'ai',
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
});
beforeEach(() => {
  vi.clearAllMocks();
  useDeviceStore.setState({
    activeId: 'android:test',
    devices: [
      {
        id: 'android:test',
        uri: 'android:test',
        name: 'Android',
        kind: 'android',
        status: 'connected',
        resolution: [720, 1280],
        fps: 30,
      },
    ],
  });
  useGameProfileStore.setState({ profiles: [], activeId: null });
  useKeyboardMapStore.setState({ editing: false, enabled: false });
  useUiStore.setState({ recordMode: 'off', recordActionMode: false });
});
describe('AI tools → persisted mapping → scrcpy RPC', () => {
  it('creates a mapping then executes movement and attack on independent contacts', async () => {
    await executeToolCall(
      call('configure_keyboard_mapping', {
        name: 'AI方案',
        joystick: { centerX: 0.2, centerY: 0.8, radius: 0.1 },
        buttons: [{ key: 'J', label: '攻击', x: 0.8, y: 0.7 }],
      }),
      'full',
    );
    expect(rpc).not.toHaveBeenCalled();
    const result = await executeToolCall(
      call('keyboard_control', {
        mode: 'mapped',
        events: [
          { atMs: 0, phase: 'down', key: 'W' },
          { atMs: 0, phase: 'down', key: 'J' },
          { atMs: 0, phase: 'up', key: 'J' },
          { atMs: 0, phase: 'up', key: 'W' },
        ],
      }),
      'control',
    );
    expect(JSON.parse(result.content)).toMatchObject({
      mode: 'mapped',
      device: 'android:test',
      eventsExecuted: 4,
    });
    const packets = vi.mocked(rpc).mock.calls.map(([method, params]): Record<string, unknown> => ({
      method,
      ...(params as Record<string, unknown>),
    }));
    expect(packets.every((p) => p.method === 'device.input' && p.deviceId === 'android:test')).toBe(true);
    expect(new Set(packets.map((p) => p.owner)).size).toBe(1);
    expect(packets.map((p) => p.event)).toEqual([
      { type: 'touch', phase: 'down', pointerId: 0, x: 0.2, y: 0.8 },
      { type: 'touch', phase: 'move', pointerId: 0, x: 0.2, y: 0.8 - 0.1 },
      { type: 'touch', phase: 'down', pointerId: 1, x: 0.8, y: 0.7 },
      { type: 'touch', phase: 'up', pointerId: 1, x: 0.8, y: 0.7 },
      { type: 'touch', phase: 'up', pointerId: 0, x: 0.2, y: 0.8 - 0.1 },
      { type: 'release' },
    ]);
  });
  it('native keyboard bypasses mapping and always releases its owner', async () => {
    await executeToolCall(
      call('keyboard_control', { mode: 'native', events: [{ atMs: 0, phase: 'down', key: 'j' }] }),
      'control',
    );
    expect(vi.mocked(rpc).mock.calls.map(([, params]) => (params as { event: unknown }).event)).toEqual([
      { type: 'key', phase: 'down', keycode: 38, repeat: 0, metastate: 0 },
      { type: 'release' },
    ]);
  });
});
