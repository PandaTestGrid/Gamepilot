import { afterEach, expect, it, vi } from 'vitest';

import { hideAiCursor, useAiCursor } from './ai-cursor';
import { startAiCursorSync } from './ai-cursor-sync';

afterEach(() => {
  hideAiCursor();
  vi.unstubAllGlobals();
});

it('主窗口同步落点，独立画面打开时可补取，停止时同步移除', () => {
  const channel = { onmessage: null as null | ((event: { data: unknown }) => void), postMessage: vi.fn(), close: vi.fn() };
  vi.stubGlobal('BroadcastChannel', class { constructor() { return channel; } });
  const stop = startAiCursorSync(false);
  const cursor = { deviceId: 'win', x: 0.2, y: 0.3, seq: 1, action: 'click' } as const;
  useAiCursor.setState({ cursor });
  expect(channel.postMessage).toHaveBeenLastCalledWith({ cursor });
  channel.postMessage.mockClear();
  channel.onmessage?.({ data: 'request' });
  expect(channel.postMessage).toHaveBeenCalledWith({ cursor });
  hideAiCursor();
  expect(channel.postMessage).toHaveBeenLastCalledWith({ cursor: null });
  stop();
  const detach = startAiCursorSync(true);
  expect(channel.postMessage).toHaveBeenLastCalledWith('request');
  channel.onmessage?.({ data: { cursor } });
  expect(useAiCursor.getState().cursor).toEqual(cursor);
  channel.onmessage?.({ data: { cursor: null } });
  expect(useAiCursor.getState().cursor).toBeNull();
  detach();
});
