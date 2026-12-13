import { useEffect } from 'react';

import { bindAndroidClipboard } from '@/lib/input/android-clipboard';
import { androidKeycode, androidMetaState } from '@/lib/input/android-keyboard';
import { createRealtimeInput } from '@/lib/input/realtime-input';
import { useDeviceStore } from '@/stores/device.store';
import { useKeyboardMapStore } from '@/stores/keyboardMap.store';
import { useUiStore } from '@/stores/ui.store';
import { useTargetScreenEditStore } from '@/stores/targetScreenEdit.store';

/** Only the focused device viewport captures the physical keyboard. App forms remain local. */
export function useRealtimeKeyboard(): void {
  const deviceId = useDeviceStore((s) => s.activeId);
  const device = useDeviceStore((s) => s.devices.find((d) => d.id === s.activeId));
  const control = useUiStore((s) => s.controlMode);
  const recordMode = useUiStore((s) => s.recordMode);
  const editing = useKeyboardMapStore((s) => s.editing);
  const mapped = useKeyboardMapStore((s) => s.enabled);
  const targetEditing = useTargetScreenEditStore((s) => deviceId !== null && s.deviceId === deviceId);
  const android = device?.kind === 'android' || device?.kind === 'emulator';
  useEffect(() => {
    if (
      !android ||
      !deviceId ||
      !control ||
      recordMode !== 'off' ||
      editing ||
      targetEditing ||
      mapped ||
      device?.status !== 'connected'
    )
      return;
    let input = createRealtimeInput(deviceId);
    const pressed = new Map<string, { keycode: number; repeat: number }>();
    const viewportFocused = (): boolean => {
      const focused = document.activeElement;
      if (focused?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return false;
      return focused?.closest('[data-screen-device]')?.getAttribute('data-screen-device') === deviceId;
    };
    const clipboard = bindAndroidClipboard(deviceId, viewportFocused, () => input);
    const release = (): void => {
      pressed.clear();
      void input.dispose();
      input = createRealtimeInput(deviceId);
    };
    const down = (event: KeyboardEvent): void => {
      if (!viewportFocused() || event.isComposing || event.key === 'Process' || event.key === 'Dead') return;
      if (clipboard.keydown(event)) return;
      const keycode = androidKeycode(event);
      if (keycode === null) return;
      event.preventDefault();
      const identity = event.code || event.key;
      const previous = pressed.get(identity);
      const repeat = previous ? previous.repeat + 1 : 0;
      pressed.set(identity, { keycode, repeat });
      void input.send({ type: 'key', phase: 'down', keycode, repeat, metastate: androidMetaState(event) });
    };
    const up = (event: KeyboardEvent): void => {
      const identity = event.code || event.key;
      const held = pressed.get(identity);
      if (!held) return;
      event.preventDefault();
      pressed.delete(identity);
      void input.send({
        type: 'key',
        phase: 'up',
        keycode: held.keycode,
        metastate: androidMetaState(event),
      });
    };
    const focus = (): void => {
      if (!viewportFocused()) release();
    };
    const visibility = (): void => {
      if (document.hidden) release();
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', release);
    document.addEventListener('focusin', focus);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      clipboard.dispose();
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', release);
      document.removeEventListener('focusin', focus);
      document.removeEventListener('visibilitychange', visibility);
      void input.dispose();
    };
  }, [android, deviceId, device?.status, control, recordMode, editing, mapped, targetEditing]);
}
