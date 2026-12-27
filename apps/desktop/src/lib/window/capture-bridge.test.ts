import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(() => Promise.resolve()) }));
vi.mock('@tauri-apps/api/event', () => ({ emit: vi.fn(() => Promise.resolve()), listen: vi.fn(() => Promise.resolve(() => undefined)) }));

import {
  completeRemoteCapture,
  requestRemoteCapture,
  startCaptureBridge,
  useRemoteCaptureStore,
} from './capture-bridge';

class FakeChannel {
  static all: FakeChannel[] = [];
  static posted: unknown[] = [];
  private handlers: ((event: MessageEvent) => void)[] = [];
  constructor(readonly name: string) {
    FakeChannel.all.push(this);
  }
  postMessage(data: unknown): void {
    FakeChannel.posted.push(data);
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

describe('跨窗口录制桥', () => {
  let stop: (() => void) | undefined;
  beforeEach(() => {
    vi.stubGlobal('BroadcastChannel', FakeChannel);
    FakeChannel.all = [];
    FakeChannel.posted = [];
    useRemoteCaptureStore.setState({ request: null });
  });
  afterEach(() => {
    stop?.();
    stop = undefined;
    vi.unstubAllGlobals();
    FakeChannel.all = [];
    FakeChannel.posted = [];
  });

  it('发起窗口收到画面窗口的 result 后回调录制结果', () => {
    stop = startCaptureBridge();
    const onResult = vi.fn();
    requestRemoteCapture(
      { workflowRoot: '/wf-a', deviceId: 'dev-a', mode: 'marquee' },
      { onResult, onError: vi.fn() },
    );
    const requestMessage = FakeChannel.posted.find(
      (message) => (message as { kind?: string }).kind === 'request',
    ) as
      | { id: string; source: string; request: { requestId: string; requester: string } }
      | undefined;
    expect(requestMessage).toBeDefined();
    const external = new FakeChannel('gamepilot:remote-capture');
    external.postMessage({
      id: 'result-1',
      source: 'other-window',
      kind: 'result',
      requestId: requestMessage!.request.requestId,
      requester: requestMessage!.request.requester,
      payload: { kind: 'marquee', rect: [0.1, 0.2, 0.3, 0.4], resolution: [1000, 500], score: 0 },
    });
    expect(onResult).toHaveBeenCalledWith({
      kind: 'marquee',
      rect: [0.1, 0.2, 0.3, 0.4],
      resolution: [1000, 500],
      score: 0,
    });
  });

  it('画面窗口完成采集后广播 result 并清空本地请求', () => {
    useRemoteCaptureStore.setState({
      request: {
        requestId: 'r1',
        requester: 'workflow-window',
        workflowRoot: '/wf-a',
        deviceId: 'dev-a',
        mode: 'click-coord',
      },
    });
    completeRemoteCapture({ kind: 'point', x: 0.5, y: 0.25, resolution: [1000, 500] });
    expect(useRemoteCaptureStore.getState().request).toBeNull();
    expect(
      FakeChannel.posted.some(
        (message) =>
          (message as { kind?: string }).kind === 'result' &&
          (message as { requester?: string }).requester === 'workflow-window',
      ),
    ).toBe(true);
  });
});
