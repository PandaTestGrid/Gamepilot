import { useEffect, useRef } from 'react';

import { androidKeycode, androidMetaState } from '@/lib/input/android-keyboard';
import { createRealtimeInput, type RealtimeInput } from '@/lib/input/realtime-input';

/** IME commits go immediately; editing/navigation keys keep their down/up lifecycle. */
export function RealtimeTextInput({ deviceId }: { readonly deviceId: string }): React.ReactNode {
  const input = useRef<RealtimeInput | null>(null);
  const composing = useRef(false);
  const held = useRef(new Map<string, number>());
  const suppress = useRef<string | null>(null);
  useEffect(() => {
    const client = createRealtimeInput(deviceId);
    const keys = held.current;
    input.current = client;
    return () => {
      void client.dispose();
      if (input.current === client) input.current = null;
      keys.clear();
    };
  }, [deviceId]);
  const text = (value: string): void => {
    if (value) void input.current?.send({ type: 'text', text: value });
  };
  const clear = (): void => {
    held.current.clear();
    void input.current?.release();
  };
  useEffect(() => {
    const hidden = (): void => {
      if (document.hidden) clear();
    };
    window.addEventListener('blur', clear);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('blur', clear);
      document.removeEventListener('visibilitychange', hidden);
    };
  }, []);
  return (
    <div className="flex shrink-0 flex-col gap-1">
      <input
        autoFocus
        data-testid="device-text-input"
        aria-label="实时输入到 Android"
        placeholder="实时输入到 Android · 支持输入法提交 · 无需回车发送"
        className="h-8 min-w-0 w-full rounded-sm border border-line bg-canvas px-2 text-body text-fg placeholder:text-dim focus:border-brand focus:outline-none"
        onBlur={clear}
        onCompositionStart={() => {
          composing.current = true;
          suppress.current = null;
        }}
        onCompositionEnd={(event) => {
          composing.current = false;
          const value = event.data || event.currentTarget.value;
          text(value);
          suppress.current = value;
          event.currentTarget.value = '';
        }}
        onChange={(event) => {
          if (composing.current || ('isComposing' in event.nativeEvent && event.nativeEvent.isComposing))
            return;
          const value = event.currentTarget.value;
          if (suppress.current !== null && value === suppress.current) suppress.current = null;
          else {
            suppress.current = null;
            text(value);
          }
          event.currentTarget.value = '';
        }}
        onKeyDown={(event) => {
          if (
            composing.current ||
            event.nativeEvent.isComposing ||
            event.key === 'Process' ||
            event.key === 'Dead'
          )
            return;
          // Printable characters are delivered by input/composition, not duplicated as keycodes.
          if (event.key.length === 1 && !event.ctrlKey && !event.altKey && !event.metaKey) return;
          if (event.key === 'Tab') return; // Preserve a keyboard route out of this input.
          const keycode = androidKeycode(event.nativeEvent);
          if (keycode === null) return;
          event.preventDefault();
          const id = event.code || event.key;
          const repeat = event.repeat ? (held.current.get(id) ?? 0) + 1 : 0;
          held.current.set(id, repeat);
          void input.current?.send({
            type: 'key',
            phase: 'down',
            keycode,
            repeat,
            metastate: androidMetaState(event.nativeEvent),
          });
        }}
        onKeyUp={(event) => {
          const id = event.code || event.key;
          if (!held.current.has(id)) return;
          const keycode = androidKeycode(event.nativeEvent);
          held.current.delete(id);
          if (keycode !== null) {
            event.preventDefault();
            void input.current?.send({
              type: 'key',
              phase: 'up',
              keycode,
              metastate: androidMetaState(event.nativeEvent),
            });
          }
        }}
      />
      <span className="text-badge text-dim">
        scrcpy 实时粘贴（会覆盖设备剪贴板，Android 7+）；点击画面转发实体键盘，开启映射时优先游戏键位。
      </span>
    </div>
  );
}
