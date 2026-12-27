/** One normalized hot spot for both the device preview and the native desktop overlay. */
import { invoke } from '@tauri-apps/api/core';
import { create } from 'zustand';

import { devicePoint, endAgentPointer } from '@/lib/rpc';
import { createInputOwner } from '@/lib/input/input-owner';
import { useDeviceStore } from '@/stores/device.store';

type CursorAction = 'idle' | 'click' | 'right_click' | 'drag' | 'type' | 'key';
interface Cursor {
  deviceId: string;
  x: number;
  y: number;
  action: CursorAction;
  seq: number;
}

export const useAiCursor = create<{ cursor: Cursor | null }>(() => ({ cursor: null }));
const labels: Record<CursorAction, string> = {
  idle: '', click: '点击', right_click: '右键', drag: '拖动', type: '输入', key: '按键',
};
let sequence = 0;
let lastPoint: { x: number; y: number } | null = null;
const owners = new Set<'chat' | 'duplex'>();
let unsubscribe: (() => void) | undefined;
let pointer: { deviceId: string; owner: string } | undefined;

export function pointerSession(deviceId: string): string | undefined {
  if (!owners.size || deviceId !== activeWindowsDeviceId()) return undefined;
  pointer ??= { deviceId, owner: createInputOwner('agent') };
  return pointer.owner;
}

export function finishPointerSession(): void {
  if (!pointer) return;
  const { deviceId, owner } = pointer;
  pointer = undefined;
  void endAgentPointer(deviceId, owner).catch(() => undefined);
}

function activeWindowsDeviceId(): string | null {
  const { activeId, devices } = useDeviceStore.getState();
  const device = devices.find((item) => item.id === activeId);
  return device?.kind === 'windows' && device.status === 'connected' ? device.id : null;
}

async function show(deviceId: string, action: CursorAction, x: number, y: number): Promise<void> {
  const seq = ++sequence;
  useAiCursor.setState({ cursor: { deviceId, x, y, action, seq } });
  if (!('__TAURI_INTERNALS__' in globalThis)) return;
  try {
    const point = lastPoint && (action === 'key' || action === 'type')
      ? lastPoint
      : await devicePoint(deviceId, x, y);
    if (seq !== sequence || activeWindowsDeviceId() !== deviceId) return;
    lastPoint = { x: Math.round(point.x), y: Math.round(point.y) };
    await invoke('ai_cursor_show', { ...lastPoint, action, label: labels[action] });
  } catch (error) {
    if (seq !== sequence) return;
    lastPoint = null;
    void invoke('ai_cursor_hide').catch(() => undefined);
    console.warn('AI 桌面光标显示失败', error);
  }
}

export function hideAiCursor(): void {
  finishPointerSession();
  sequence++;
  lastPoint = null;
  useAiCursor.setState({ cursor: null });
  if ('__TAURI_INTERNALS__' in globalThis) void invoke('ai_cursor_hide').catch(() => undefined);
}

function syncTarget(): void {
  const cursor = useAiCursor.getState().cursor;
  const deviceId = activeWindowsDeviceId();
  if (cursor?.deviceId === deviceId) return;
  if (cursor) hideAiCursor();
  if (deviceId) void show(deviceId, 'idle', 0.5, 0.5);
}

// A delegated chat turn can finish while the duplex session still owns the pointer.
export function setAiCursorOwner(owner: 'chat' | 'duplex', active: boolean): void {
  if (active) {
    owners.add(owner);
    unsubscribe ??= useDeviceStore.subscribe((state, previous) => {
      if (state.activeId !== previous.activeId || state.devices !== previous.devices) syncTarget();
    });
    syncTarget();
  } else if (owners.delete(owner) && !owners.size) {
    unsubscribe?.();
    unsubscribe = undefined;
    hideAiCursor();
  }
}

export async function showAiCursorForTool(toolName: string, args: Record<string, unknown>): Promise<void> {
  const deviceId = activeWindowsDeviceId();
  if (!deviceId) return;
  const cursor = useAiCursor.getState().cursor;
  if (cursor && cursor.deviceId !== deviceId) hideAiCursor();
  if (toolName === 'tap_screen' || toolName === 'tap_and_verify' || toolName === 'swipe_screen') {
    const drag = toolName === 'swipe_screen';
    const x = Number(drag ? args.fromX : args.x);
    const y = Number(drag ? args.fromY : args.y);
    if (![x, y].every((value) => value >= 0 && value <= 1)) return;
    return show(deviceId, drag ? 'drag' : args.button === 'right' ? 'right_click' : 'click', x, y);
  }
  if (['type_text', 'press_key', 'keyboard_control'].includes(toolName)) {
    const previous = cursor?.deviceId === deviceId ? cursor : null;
    return show(deviceId, toolName === 'type_text' ? 'type' : 'key', previous?.x ?? 0.5, previous?.y ?? 0.5);
  }
}
