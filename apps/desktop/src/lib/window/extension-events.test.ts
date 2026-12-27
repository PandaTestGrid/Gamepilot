import { expect, it, vi } from 'vitest';
import { onExtensionChange, publishExtensionChange } from './extension-events';

it('在当前窗口广播更新，也接收其他窗口的扩展更新，注销后不再通知', () => {
  const listener = vi.fn();
  const stop = onExtensionChange(listener);
  try {
    publishExtensionChange();
    const revision = window.localStorage.getItem('gamepilot:extensions-revision');
    expect(revision).toBeTruthy();
    expect(listener).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new StorageEvent('storage', { key: 'another-preference' }));
    expect(listener).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new StorageEvent('storage', { key: 'gamepilot:extensions-revision' }));
    expect(listener).toHaveBeenCalledTimes(2);
    stop();
    publishExtensionChange();
    expect(listener).toHaveBeenCalledTimes(2);
  } finally {
    stop();
    window.localStorage.removeItem('gamepilot:extensions-revision');
  }
});
