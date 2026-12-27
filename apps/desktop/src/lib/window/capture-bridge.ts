/**
 * 跨窗口录制桥。
 *
 * 独立工作流窗口发起录制时，真正的画面可能在主窗口或独立画面窗口。
 * 这里把“发起窗口”和“画面窗口”解耦：
 *   - 发起窗口只发 request，收到 result 后在自己的工作流里填表/写步骤；
 *   - 主窗口负责决定去哪块画面采集（主窗口内嵌画面 / 独立画面窗口）；
 *   - 采集窗口只负责显示录制覆盖层并回传归一化坐标，不动自己的工作流。
 */
import { invoke } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';
import { create } from 'zustand';

import type { SwipeTrack } from '@/lib/input/touch-gesture';
import { readPaneQuery } from '@/lib/window/windows';
import { useDeviceStore } from '@/stores/device.store';
import { useUiStore } from '@/stores/ui.store';

const CHANNEL = 'gamepilot:remote-capture';
const SOURCE = Math.random().toString(36).slice(2);

export type CaptureMode = 'marquee' | 'pick' | 'click-region' | 'click-coord' | 'swipe';

export interface CaptureRequest {
  readonly requestId: string;
  readonly requester: string;
  readonly workflowRoot: string;
  readonly deviceId: string;
  readonly mode: CaptureMode;
  readonly pickSize?: number;
  readonly swipeMode?: 'single' | 'track';
}

export type CapturePayload =
  | {
      readonly kind: 'marquee';
      readonly rect: readonly [number, number, number, number];
      readonly resolution: readonly [number, number];
      readonly score: number;
    }
  | {
      readonly kind: 'pick';
      readonly rect: readonly [number, number, number, number];
      readonly resolution: readonly [number, number];
      readonly score: number;
      readonly pickCenter: readonly [number, number];
    }
  | {
      readonly kind: 'region';
      readonly rect: readonly [number, number, number, number];
      readonly resolution: readonly [number, number];
    }
  | {
      readonly kind: 'point';
      readonly x: number;
      readonly y: number;
      readonly resolution: readonly [number, number];
    }
  | {
      readonly kind: 'swipe';
      readonly x: number;
      readonly y: number;
      readonly toX: number;
      readonly toY: number;
      readonly durationMs: number;
      readonly track?: SwipeTrack;
    };

export interface RemoteCaptureRuntime {
  readonly request: CaptureRequest;
  readonly onCapture: (payload: CapturePayload) => void;
}

type BridgeMessage =
  | {
      readonly id: string;
      readonly source: string;
      readonly kind: 'request';
      readonly request: CaptureRequest;
    }
  | {
      readonly id: string;
      readonly source: string;
      readonly kind: 'execute';
      readonly target: 'screen' | 'main';
      readonly request: CaptureRequest;
    }
  | {
      readonly id: string;
      readonly source: string;
      readonly kind: 'result';
      readonly requestId: string;
      readonly requester: string;
      readonly payload: CapturePayload;
    }
  | {
      readonly id: string;
      readonly source: string;
      readonly kind: 'cancel';
      readonly requestId: string;
      readonly requester: string;
    }
  | {
      readonly id: string;
      readonly source: string;
      readonly kind: 'failed';
      readonly requestId: string;
      readonly requester: string;
      readonly error: string;
    };

interface PendingRequest {
  readonly onResult: (payload: CapturePayload) => void;
  readonly onError: (message: string) => void;
  readonly onCancel?: () => void;
}

const pending = new Map<string, PendingRequest>();
let sequence = 0;
function nextId(): string {
  sequence += 1;
  return `${SOURCE}-${sequence}`;
}

function isTauri(): boolean {
  return typeof globalThis === 'object' && '__TAURI_INTERNALS__' in globalThis;
}

function send(message: BridgeMessage): void {
  const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL);
  if (channel) {
    channel.postMessage(message);
    channel.close();
  }
  if (isTauri()) {
    void emit(CHANNEL, message).catch(() => undefined);
  }
}

export const useRemoteCaptureStore = create<{
  request: CaptureRequest | null;
  setRequest: (request: CaptureRequest | null) => void;
}>((set) => ({
  request: null,
  setRequest: (request) => set({ request }),
}));

/** 采集窗口完成一次录制：把结果回传给发起窗口，并清掉本地覆盖层。 */
export function completeRemoteCapture(payload: CapturePayload): void {
  const request = useRemoteCaptureStore.getState().request;
  if (!request) {
    return;
  }
  send({
    id: nextId(),
    source: SOURCE,
    kind: 'result',
    requestId: request.requestId,
    requester: request.requester,
    payload,
  });
  useRemoteCaptureStore.setState({ request: null });
}

export function cancelRemoteCapture(): void {
  const request = useRemoteCaptureStore.getState().request;
  if (!request) {
    return;
  }
  send({
    id: nextId(),
    source: SOURCE,
    kind: 'cancel',
    requestId: request.requestId,
    requester: request.requester,
  });
  useRemoteCaptureStore.setState({ request: null });
}

/** 发起一次跨窗口录制；返回的 cancel 会通知画面窗口退出录制。 */
export function requestRemoteCapture(
  input: Omit<CaptureRequest, 'requestId' | 'requester'>,
  handlers: PendingRequest,
): { cancel: () => void } {
  const requestId = nextId();
  const request: CaptureRequest = { ...input, requestId, requester: SOURCE };
  pending.set(requestId, handlers);
  send({ id: nextId(), source: SOURCE, kind: 'request', request });
  return {
    cancel: () => {
      if (!pending.delete(requestId)) {
        return;
      }
      send({
        id: nextId(),
        source: SOURCE,
        kind: 'cancel',
        requestId,
        requester: SOURCE,
      });
    },
  };
}

/**
 * 每个窗口启动一次：
 * - 主窗口：收到 request 后选画面宿主（内嵌画面 / 独立画面窗口）
 * - 独立画面窗口：收到 execute 后挂起自己的远程录制态
 * - 所有窗口：收到 result/failed 后唤醒发起窗口
 */
export function startCaptureBridge(): () => void {
  let disposed = false;
  let unlisten: (() => void) | undefined;
  const seen = new Set<string>();
  const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL);

  const receive = (message: unknown): void => {
    if (disposed || !message || typeof message !== 'object') {
      return;
    }
    const value = message as BridgeMessage;
    if (value.source === SOURCE || seen.has(value.id)) {
      return;
    }
    seen.add(value.id);
    if (seen.size > 300) {
      const oldest = seen.values().next().value;
      if (oldest) {
        seen.delete(oldest);
      }
    }

    const pane = readPaneQuery().pane;
    if (value.kind === 'request') {
      if (pane !== null) {
        return;
      }
      void (async () => {
        const request = value.request;
        const device = useDeviceStore.getState().devices.find((item) => item.id === request.deviceId);
        if (!device || device.status !== 'connected') {
          send({
            id: nextId(),
            source: SOURCE,
            kind: 'failed',
            requestId: request.requestId,
            requester: request.requester,
            error: '设备未连接，无法录制',
          });
          return;
        }
        if (device.windowed) {
          try {
            await invoke('focus_screen_window', { deviceId: request.deviceId });
            send({
              id: nextId(),
              source: SOURCE,
              kind: 'execute',
              target: 'screen',
              request,
            });
            return;
          } catch {
            // 独立画面窗口已经不在了：复位标志，继续用主窗口里的画面。
            useDeviceStore.getState().markWindowed(request.deviceId, false);
          }
        }
        if (!useUiStore.getState().leftPaneOpen) {
          useUiStore.setState({ leftPaneOpen: true });
        }
        if (useDeviceStore.getState().activeId !== request.deviceId) {
          useDeviceStore.getState().setActive(request.deviceId);
        }
        useRemoteCaptureStore.setState({ request });
        await invoke('focus_main_window').catch(() => undefined);
      })();
      return;
    }

    if (value.kind === 'execute') {
      if (pane !== 'screen' || value.target !== 'screen') {
        return;
      }
      const ownDevice = readPaneQuery().deviceId;
      if (ownDevice && ownDevice !== value.request.deviceId) {
        return;
      }
      useRemoteCaptureStore.setState({ request: value.request });
      return;
    }

    if (value.kind === 'cancel') {
      const current = useRemoteCaptureStore.getState().request;
      if (current?.requestId === value.requestId) {
        useRemoteCaptureStore.setState({ request: null });
      }
      const handlers = pending.get(value.requestId);
      if (handlers) {
        pending.delete(value.requestId);
        if (handlers.onCancel) {
          handlers.onCancel();
        } else {
          handlers.onError('录制已取消');
        }
      }
      return;
    }

    if (value.kind === 'result') {
      const handlers = pending.get(value.requestId);
      if (handlers) {
        pending.delete(value.requestId);
        handlers.onResult(value.payload);
      }
      return;
    }

    if (value.kind === 'failed') {
      const handlers = pending.get(value.requestId);
      if (handlers) {
        pending.delete(value.requestId);
        handlers.onError(value.error);
      }
    }
  };

  const onChannelMessage = (event: MessageEvent): void => receive(event.data);
  channel?.addEventListener('message', onChannelMessage);
  if (isTauri()) {
    void listen<BridgeMessage>(CHANNEL, (event) => receive(event.payload))
      .then((stop) => {
        if (disposed) {
          stop();
        } else {
          unlisten = stop;
        }
      })
      .catch(() => undefined);
  }
  return () => {
    disposed = true;
    channel?.removeEventListener('message', onChannelMessage);
    channel?.close();
    unlisten?.();
  };
}
