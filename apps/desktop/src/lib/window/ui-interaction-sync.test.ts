import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/event', () => ({
  emit: vi.fn(() => Promise.resolve()),
  listen: vi.fn(() => Promise.resolve(() => undefined)),
}));

import { useUiStore } from '@/stores/ui.store';

import { startUiInteractionSync } from './ui-interaction-sync';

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

describe('主窗口与独立画面窗口的交互态同步', () => {
  beforeEach(() => {
    vi.useRealTimers();
    vi.stubGlobal('BroadcastChannel', FakeChannel);
    FakeChannel.all = [];
    FakeChannel.posted = [];
    useUiStore.setState({
      recordMode: 'off',
      recordKind: 'template',
      controlMode: true,
      recordActionMode: false,
      pickSize: 120,
      draft: null,
      pendingFlowRecStepId: null,
      pendingFlowRecSlot: null,
      pendingPolicyRec: null,
      pendingFlowClickRegionStepId: null,
      pendingFlowClickCoordStepId: null,
      pendingFlowSwipeStepId: null,
      pendingFlowSwipeMode: 'track',
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    FakeChannel.all = [];
    FakeChannel.posted = [];
  });

  it('主窗口开始录制后，独立窗口收到同一组录制/目标状态', () => {
    const stop = startUiInteractionSync();
    FakeChannel.posted = [];
    useUiStore.setState({
      recordMode: 'marquee',
      controlMode: false,
      pendingFlowRecStepId: 'step-1',
      pendingFlowRecSlot: { groupIndex: 0, rowIndex: 1 },
    });
    expect(
      FakeChannel.posted.some(
        (message) =>
          (message as { kind?: string; patch?: Record<string, unknown> }).kind === 'patch' &&
          (message as { patch?: Record<string, unknown> }).patch?.recordMode === 'marquee' &&
          (message as { patch?: Record<string, unknown> }).patch?.pendingFlowRecStepId === 'step-1',
      ),
    ).toBe(true);
    stop();
  });

  it('独立窗口发来的录制/控制状态会应用到本窗口', () => {
    const stop = startUiInteractionSync();
    const source = FakeChannel.all[0]!;
    const remote = new FakeChannel(source.name);
    remote.postMessage({
      id: 'remote-1',
      source: 'other-window',
      kind: 'patch',
      patch: {
        recordMode: 'marquee',
        controlMode: false,
        pendingFlowClickCoordStepId: 'step-2',
      },
    });
    expect(useUiStore.getState().recordMode).toBe('marquee');
    expect(useUiStore.getState().controlMode).toBe(false);
    expect(useUiStore.getState().pendingFlowClickCoordStepId).toBe('step-2');
    stop();
  });
});
