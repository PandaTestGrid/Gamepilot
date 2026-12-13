/** Clipboard shortcuts only inside the active Android viewport; local editors stay native. */
import { copyAndroidClipboard } from '@/lib/rpc/devices';
import { useSessionStore } from '@/stores/session.store';
import type { RealtimeInput } from './realtime-input';

export function bindAndroidClipboard(
  deviceId: string,
  focused: () => boolean,
  input: () => RealtimeInput,
): { keydown: (event: KeyboardEvent) => boolean; dispose: () => void } {
  let alive = true;
  let copying = false;
  let epoch = 0;
  const valid = (): boolean => alive && focused();
  const report = (error: unknown): void => {
    if (valid()) useSessionStore.setState({ error: `Android 剪贴板操作失败：${String(error)}` });
  };
  const copy = async (): Promise<void> => {
    if (copying) return;
    copying = true;
    const generation = epoch;
    try {
      if (!navigator.clipboard?.writeText) throw new Error('当前窗口无法访问系统剪贴板');
      const result = await copyAndroidClipboard(deviceId);
      if (valid() && generation === epoch) await navigator.clipboard.writeText(result.text);
    } catch (error) {
      report(error);
    } finally {
      copying = false;
    }
  };
  const paste = (event: ClipboardEvent): void => {
    if (!valid()) return;
    event.preventDefault();
    epoch += 1;
    const text = event.clipboardData?.getData('text/plain');
    if (text) void input().send({ type: 'text', text });
  };
  const invalidate = (): void => { epoch += 1; };
  document.addEventListener('paste', paste);
  document.addEventListener('focusin', invalidate);
  window.addEventListener('blur', invalidate);
  return {
    keydown(event) {
      if (!valid() || event.altKey || event.shiftKey || !(event.ctrlKey || event.metaKey)) return false;
      const code = event.code || `Key${event.key.toUpperCase()}`;
      if (code !== 'KeyC' && code !== 'KeyV') return false;
      if (code === 'KeyC') {
        event.preventDefault();
        if (!event.repeat) void copy();
      }
      if (code === 'KeyV' && navigator.clipboard?.readText) {
        event.preventDefault();
        if (!event.repeat) {
          const generation = ++epoch;
          void navigator.clipboard.readText().then((text) => {
            if (valid() && generation === epoch && text) void input().send({ type: 'text', text });
          }).catch(report);
        }
      }
      // Without readText support, let native paste deliver data. Never also forward Ctrl+V.
      return true;
    },
    dispose() {
      alive = false;
      document.removeEventListener('paste', paste);
      document.removeEventListener('focusin', invalidate);
      window.removeEventListener('blur', invalidate);
    },
  };
}
