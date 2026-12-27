import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

const html = readFileSync('../../extensions/download_watch/ui/index.html', 'utf8');
const android = { device: { id: 'android:test', name: '安卓设备', kind: 'android' } };

it('监视面板只在主动开始后读画面，并在停止或换设备后丢弃旧结果', async () => {
  const invoke = vi.fn<() => Promise<{ frameId: string; percent: number }>>();
  let updateContext: (context: typeof android) => void = () => undefined;
  const onContextChanged = (listener: typeof updateContext): (() => void) => {
    updateContext = listener;
    return () => undefined;
  };
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  const panel = document.body.appendChild(document.createElement('div'));
  panel.append(...parsed.body.childNodes);
  const setTimeout = vi.fn(() => 1);
  const clearTimeout = vi.fn();
  runInNewContext(panel.querySelector('script')?.textContent ?? '', {
    window: { gamepilot: { context: android, invoke, onContextChanged }, addEventListener: vi.fn() },
    document,
    performance,
    setTimeout,
    clearTimeout,
  });
  const toggle = document.querySelector<HTMLButtonElement>('#toggle')!;
  const displayed = (): string | null | undefined => document.querySelector('#percent')?.textContent;
  try {
    expect(invoke).not.toHaveBeenCalled();
    expect(toggle.textContent).toBe('开始监视');
    invoke.mockResolvedValueOnce({ frameId: 'first', percent: 40 });
    toggle.click();
    expect(invoke).toHaveBeenCalledWith('sample', { deviceId: 'android:test' });
    expect(toggle.textContent).toBe('停止监视');
    await waitFor(() => expect(displayed()).toBe('40.0%'));
    expect(setTimeout).toHaveBeenCalledWith(expect.any(Function), 3000);
    toggle.click();
    expect(toggle.textContent).toBe('开始监视');
    expect(document.querySelector('#status')?.textContent).toBe('已停止');
    expect(clearTimeout).toHaveBeenLastCalledWith(1);

    let resolveSample: (result: { frameId: string; percent: number }) => void = () => undefined;
    invoke.mockReturnValueOnce(new Promise((resolve) => { resolveSample = resolve; }));
    toggle.click();
    updateContext({ device: { ...android.device, id: 'android:other', name: '另一台设备' } });
    resolveSample({ frameId: 'stale', percent: 99 });
    await waitFor(() => expect(toggle.disabled).toBe(false));
    expect(displayed()).toBe('—');
    expect(toggle.textContent).toBe('开始监视');
    expect(invoke).toHaveBeenCalledTimes(2);
  } finally {
    panel.remove();
  }
});
