import { beforeEach, describe, expect, it, vi } from 'vitest';

import { executeToolCall, type ToolCall } from './agent-tools';
import { rpc } from '@/lib/rpc/transport';
import { useDeviceStore } from '@/stores/device.store';

vi.mock('@/lib/rpc/transport', () => ({ rpc: vi.fn(() => Promise.resolve({ ok: true })) }));

const OWNER = 'agent:00000000-0000-4000-8000-000000000001';
const call = (name: string, args: Record<string, unknown>): ToolCall => ({
  id: name,
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
});

beforeEach(() => {
  vi.clearAllMocks();
  useDeviceStore.setState({ activeId: 'windows:game' });
});

describe('AI 设备控制所有者', () => {
  it('点击、拖动、触控和按键都携带同一个 agent owner', async () => {
    const context = { deviceInputOwner: OWNER };
    await executeToolCall(call('tap_screen', { x: 0.2, y: 0.3 }), 'control', undefined, context);
    await executeToolCall(
      call('swipe_screen', { fromX: 0.1, fromY: 0.2, toX: 0.4, toY: 0.5, durationMs: 120 }),
      'control',
      undefined,
      context,
    );
    await executeToolCall(
      call('touch_screen', { phase: 'down', x: 0.5, y: 0.6 }),
      'control',
      undefined,
      context,
    );
    await executeToolCall(call('press_key', { key: 'space' }), 'control', undefined, context);
    await executeToolCall(call('type_text', { text: '早上好' }), 'control', undefined, context);

    const packets = vi.mocked(rpc).mock.calls.map(([method, params]): Record<string, unknown> => ({
      method,
      ...(params as Record<string, unknown>),
    }));
    expect(packets.map((item) => item.method)).toEqual([
      'device.tap',
      'device.swipe',
      'device.touch',
      'device.key',
      'device.text',
    ]);
    expect(packets.every((item) => item.deviceId === 'windows:game')).toBe(true);
    expect(packets.every((item) => item.owner === OWNER)).toBe(true);
  });
});
