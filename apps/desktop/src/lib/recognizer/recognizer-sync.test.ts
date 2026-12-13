import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/event', () => ({
  emit: vi.fn(() => Promise.resolve()),
  listen: vi.fn(() => Promise.resolve(() => undefined)),
}));

import { announceRecognizersChanged, subscribeRecognizersChanged } from './recognizer-sync';

class FakeChannel {
  static all: FakeChannel[] = [];
  private handlers: ((event: MessageEvent) => void)[] = [];
  constructor(readonly name: string) {
    FakeChannel.all.push(this);
  }
  postMessage(data: unknown): void {
    for (const other of FakeChannel.all) {
      if (other !== this && other.name === this.name) {
        for (const handler of other.handlers) handler({ data } as MessageEvent);
      }
    }
  }
  addEventListener(_type: string, handler: (event: MessageEvent) => void): void {
    this.handlers.push(handler);
  }
  removeEventListener(_type: string, handler: (event: MessageEvent) => void): void {
    this.handlers = this.handlers.filter((item) => item !== handler);
  }
  close(): void {
    FakeChannel.all = FakeChannel.all.filter((item) => item !== this);
  }
}

describe('识别器跨窗口同步', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    FakeChannel.all = [];
  });

  it('其它窗口的变更会通知刷新，本窗口自己发出的忽略', () => {
    vi.useFakeTimers();
    vi.stubGlobal('BroadcastChannel', FakeChannel);
    const handler = vi.fn();
    const stop = subscribeRecognizersChanged(handler);
    announceRecognizersChanged();
    vi.advanceTimersByTime(100);
    expect(handler).not.toHaveBeenCalled();

    const [listener] = FakeChannel.all;
    const foreign = new FakeChannel(listener!.name);
    foreign.postMessage({ source: 'other-window' });
    foreign.postMessage({ source: 'other-window' });
    vi.advanceTimersByTime(100);
    expect(handler).toHaveBeenCalledTimes(1);

    stop();
    foreign.postMessage({ source: 'other-window' });
    vi.advanceTimersByTime(100);
    expect(handler).toHaveBeenCalledTimes(1);
  });
});
