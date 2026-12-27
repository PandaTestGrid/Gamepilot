/** 3D 运动原语：角度→摇杆、跨调用的持续按住/松开、转视角。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  angleVector,
  executeToolCall,
  hasActiveHold,
  releaseActiveHold,
  type ToolCall,
} from './agent-tools';
import { deviceSwipe, deviceTouch } from '@/lib/rpc';
import { useAgentSceneStore } from '@/stores/agentScene.store';
import { useDeviceStore } from '@/stores/device.store';
import { useKeyboardMapStore } from '@/stores/keyboardMap.store';

vi.mock('@/lib/rpc', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  deviceTouch: vi.fn(() => Promise.resolve({ ok: true })),
  deviceSwipe: vi.fn(() => Promise.resolve({ ok: true })),
}));

const call = (name: string, args: unknown = {}): ToolCall => ({
  id: 'ai',
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
});
const motionContext = { deviceInputOwner: 'agent:motion-test' };

describe('3D 持续移动与视角', () => {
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
    useKeyboardMapStore.setState({ center: { x: 0.2, y: 0.8 }, radius: 0.1 });
    useAgentSceneStore.getState().reset();
  });

  afterEach(async () => {
    await releaseActiveHold();
  });

  it('角度→摇杆向量：0 是正前，90 是正右', () => {
    const [x0, y0] = angleVector(0);
    expect(x0).toBeCloseTo(0);
    expect(y0).toBeCloseTo(-1);
    const [x90, y90] = angleVector(90);
    expect(x90).toBeCloseTo(1);
    expect(y90).toBeCloseTo(0);
  });

  it('move_start 按住，move_update 转向，move_stop 松开', async () => {
    const started = await executeToolCall(call('move_start', { angle: 0, strength: 1 }), 'control', undefined, motionContext);
    expect(JSON.parse(started.content)).toMatchObject({ ok: true, angle: 0, hold: true });
    expect(hasActiveHold()).toBe(true);
    const calls = vi.mocked(deviceTouch).mock.calls;
    expect(calls[0]).toEqual(['android:test', 'down', 0.2, 0.8, motionContext.deviceInputOwner]);
    expect(calls[1]?.[0]).toBe('android:test');
    expect(calls[1]?.[1]).toBe('move');
    expect(calls[1]?.[2]).toBeCloseTo(0.2);
    expect(calls[1]?.[3]).toBeCloseTo(0.7);
    expect(calls[1]?.[4]).toBe(motionContext.deviceInputOwner);

    const updated = await executeToolCall(call('move_update', { angle: 90 }), 'control');
    expect(JSON.parse(updated.content)).toMatchObject({ ok: true, angle: 90, hold: true });
    const moved = vi.mocked(deviceTouch).mock.calls.at(-1);
    expect(moved?.[1]).toBe('move');
    expect(moved?.[2]).toBeCloseTo(0.3);
    expect(moved?.[3]).toBeCloseTo(0.8);
    expect(moved?.[4]).toBe(motionContext.deviceInputOwner);

    const stopped = await executeToolCall(call('move_stop'), 'control');
    expect(JSON.parse(stopped.content)).toMatchObject({ ok: true, hold: false });
    expect(hasActiveHold()).toBe(false);
    const released = vi.mocked(deviceTouch).mock.calls.at(-1);
    expect(released?.[1]).toBe('up');
    expect(released?.[2]).toBeCloseTo(0.3);
    expect(released?.[3]).toBeCloseTo(0.8);
    expect(released?.[4]).toBe(motionContext.deviceInputOwner);
  });

  it('没有 move_start 时 move_update 直接报错，move_stop 幂等成功', async () => {
    await expect(executeToolCall(call('move_update', { angle: 90 }), 'control')).rejects.toThrow(
      /没有进行中的移动/,
    );
    const stopped = await executeToolCall(call('move_stop'), 'control');
    expect(JSON.parse(stopped.content)).toMatchObject({ ok: true, hold: false });
  });

  it('取消时 releaseActiveHold 补发 up，不会把手指留在屏幕上', async () => {
    await executeToolCall(call('move_start', { angle: 180 }), 'control', undefined, motionContext);
    const deviceId = await releaseActiveHold();
    expect(deviceId).toBe('android:test');
    expect(hasActiveHold()).toBe(false);
    expect(vi.mocked(deviceTouch).mock.calls.at(-1)).toEqual([
      'android:test', 'up', 0.2, 0.9, motionContext.deviceInputOwner,
    ]);
  });

  it('turn_camera 走滑动手势，set_scene 切换技能路由场景', async () => {
    const turned = await executeToolCall(call('turn_camera', { dx: 0.1, dy: 0 }), 'control');
    expect(JSON.parse(turned.content)).toMatchObject({ ok: true, scene: 'unknown' });
    const swipe = vi.mocked(deviceSwipe).mock.calls[0] ?? [];
    expect(swipe[0]).toBe('android:test');
    expect(swipe[1]).toBeCloseTo(0.72);
    expect(swipe[2]).toBeCloseTo(0.5);
    expect(swipe[3]).toBeCloseTo(0.82);
    expect(swipe[4]).toBeCloseTo(0.5);
    expect(swipe[5]).toBe(300);

    await executeToolCall(call('set_scene', { scene: '3d', reason: '自由视角' }), 'readonly');
    expect(useAgentSceneStore.getState().scene).toBe('3d');
  });
});
