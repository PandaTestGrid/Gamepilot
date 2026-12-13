import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bindAndroidClipboard } from './android-clipboard';
import { useSessionStore } from '@/stores/session.store';

const { copy, writeText, readText } = vi.hoisted(() => ({
  copy: vi.fn(), writeText: vi.fn(), readText: vi.fn(),
}));
vi.mock('@/lib/rpc/devices', () => ({ copyAndroidClipboard: copy }));
let binding: ReturnType<typeof bindAndroidClipboard>;
let focused: boolean;
const send = vi.fn();
function shortcut(code: string): KeyboardEvent {
  return new KeyboardEvent('keydown', { key: code.slice(3).toLowerCase(), code, ctrlKey: true, cancelable: true });
}
beforeEach(() => {
  vi.resetAllMocks();
  focused = true;
  copy.mockResolvedValue({ text: '手机中文' });
  readText.mockResolvedValue('电脑中文\n完整文本');
  writeText.mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText, readText } });
  useSessionStore.setState({ error: null });
  binding = bindAndroidClipboard('android:a', () => focused, () => ({ send }) as never);
});
afterEach(() => { binding.dispose(); vi.unstubAllGlobals(); });

describe('Android viewport clipboard', () => {
  it('Ctrl+C copies selected phone text into the system clipboard', async () => {
    const event = shortcut('KeyC');
    expect(binding.keydown(event)).toBe(true);
    expect(event.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith('手机中文'));
    expect(copy).toHaveBeenCalledWith('android:a');
    expect(send).not.toHaveBeenCalled();
  });
  it('Ctrl+V pastes Unicode once without forwarding the keyboard chord', async () => {
    const event = shortcut('KeyV');
    expect(binding.keydown(event)).toBe(true);
    expect(event.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith({ type: 'text', text: '电脑中文\n完整文本' }));
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('local editors retain native shortcuts and paste', () => {
    focused = false;
    const event = shortcut('KeyV');
    expect(binding.keydown(event)).toBe(false);
    expect(event.defaultPrevented).toBe(false);
    expect(readText).not.toHaveBeenCalled();
  });
  it('does not apply delayed clipboard reads after focus changes or disposal', async () => {
    let resolve!: (value: string) => void;
    readText.mockReturnValue(new Promise<string>((done) => { resolve = done; }));
    binding.keydown(shortcut('KeyV'));
    document.dispatchEvent(new Event('focusin'));
    resolve('stale');
    await Promise.resolve();
    expect(send).not.toHaveBeenCalled();
    let copied!: (value: { text: string }) => void;
    copy.mockReturnValue(new Promise<{ text: string }>((done) => { copied = done; }));
    binding.keydown(shortcut('KeyC'));
    binding.dispose();
    copied({ text: 'stale' });
    await Promise.resolve();
    expect(writeText).not.toHaveBeenCalled();
  });
  it('reports permission failures without silently forwarding shortcuts', async () => {
    readText.mockRejectedValue(new Error('clipboard permission denied'));
    binding.keydown(shortcut('KeyV'));
    await vi.waitFor(() => expect(useSessionStore.getState().error).toContain('clipboard permission denied'));
    expect(send).not.toHaveBeenCalled();
  });
  it('supports native paste events when clipboard reading is unavailable', () => {
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const event = shortcut('KeyV');
    expect(binding.keydown(event)).toBe(true);
    expect(event.defaultPrevented).toBe(false);
    const paste = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(paste, 'clipboardData', { value: { getData: () => '原生粘贴' } });
    document.dispatchEvent(paste);
    expect(paste.defaultPrevented).toBe(true);
    expect(send).toHaveBeenCalledWith({ type: 'text', text: '原生粘贴' });
  });
});
