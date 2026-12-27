/**
 * 主窗口和独立画面窗口之间的交互态同步。
 *
 * 画面弹到独立窗口后，录制/控制按钮可能点在主窗口，而画面和覆盖层在独立窗口。
 * 两边 WebView 的 Zustand store 各自一份；这里把会影响画面操作的状态做跨窗口同步。
 */
import { emit, listen } from '@tauri-apps/api/event';

import type { UiState } from '@/stores/ui/types';
import { useUiStore } from '@/stores/ui.store';

const CHANNEL = 'gamepilot:ui-interaction-state';
const SOURCE = Math.random().toString(36).slice(2);
const SYNC_KEYS = [
  'recordMode',
  'recordKind',
  'controlMode',
  'recordActionMode',
  'pickSize',
  'draft',
  'pendingFlowRecStepId',
  'pendingFlowRecSlot',
  'pendingPolicyRec',
  'pendingFlowClickRegionStepId',
  'pendingFlowClickCoordStepId',
  'pendingFlowSwipeStepId',
  'pendingFlowSwipeMode',
] as const;

type SyncKey = (typeof SYNC_KEYS)[number];
type SyncState = Pick<UiState, SyncKey>;
type SyncPatch = Partial<SyncState>;

type SyncMessage =
  | { readonly id: string; readonly source: string; readonly kind: 'patch'; readonly patch: SyncPatch }
  | { readonly id: string; readonly source: string; readonly kind: 'snapshot'; readonly state: SyncState }
  | { readonly id: string; readonly source: string; readonly kind: 'request' };

function isTauri(): boolean {
  return typeof globalThis === 'object' && '__TAURI_INTERNALS__' in globalThis;
}

function pick(state: UiState): SyncState {
  const output: Record<string, unknown> = {};
  for (const key of SYNC_KEYS) {
    output[key] = state[key];
  }
  return output as SyncState;
}

function changed(previous: UiState, next: UiState): SyncPatch | null {
  const patch: Record<string, unknown> = {};
  let hasChange = false;
  for (const key of SYNC_KEYS) {
    if (previous[key] !== next[key]) {
      patch[key] = next[key];
      hasChange = true;
    }
  }
  return hasChange ? patch : null;
}

let sequence = 0;
function nextId(): string {
  sequence += 1;
  return `${SOURCE}-${sequence}`;
}

export function startUiInteractionSync(): () => void {
  let disposed = false;
  let applyingRemote = false;
  const seen = new Set<string>();
  const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL);
  let unlisten: (() => void) | undefined;

  const send = (message: SyncMessage): void => {
    if (channel) {
      channel.postMessage(message);
    }
    if (isTauri()) {
      void emit(CHANNEL, message).catch(() => undefined);
    }
  };

  const apply = (patch: SyncPatch): void => {
    if (disposed) {
      return;
    }
    applyingRemote = true;
    try {
      useUiStore.setState(patch as Partial<UiState>);
    } finally {
      applyingRemote = false;
    }
  };

  const receive = (message: unknown): void => {
    if (disposed || !message || typeof message !== 'object') {
      return;
    }
    const value = message as SyncMessage;
    if (value.source === SOURCE || seen.has(value.id)) {
      return;
    }
    seen.add(value.id);
    if (seen.size > 200) {
      const oldest = seen.values().next().value;
      if (oldest) {
        seen.delete(oldest);
      }
    }
    if (value.kind === 'request') {
      send({ id: nextId(), source: SOURCE, kind: 'snapshot', state: pick(useUiStore.getState()) });
      return;
    }
    if (value.kind === 'snapshot') {
      apply(value.state);
      return;
    }
    apply(value.patch);
  };

  const onChannelMessage = (event: MessageEvent): void => receive(event.data);
  channel?.addEventListener('message', onChannelMessage);
  if (isTauri()) {
    void listen<SyncMessage>(CHANNEL, (event) => receive(event.payload))
      .then((stop) => {
        if (disposed) {
          stop();
        } else {
          unlisten = stop;
        }
      })
      .catch(() => undefined);
  }

  const unsubscribe = useUiStore.subscribe((state, previous) => {
    if (disposed || applyingRemote) {
      return;
    }
    const patch = changed(previous, state);
    if (patch) {
      send({ id: nextId(), source: SOURCE, kind: 'patch', patch });
    }
  });

  // 新打开的独立画面窗口先向已有窗口要一份当前交互态。
  // 留一点时间让 Tauri 的 listen 注册完成（BroadcastChannel 已同步注册）。
  const requestTimer = window.setTimeout(() => {
    if (!disposed) {
      send({ id: nextId(), source: SOURCE, kind: 'request' });
    }
  }, 50);

  return () => {
    disposed = true;
    window.clearTimeout(requestTimer);
    unsubscribe();
    channel?.removeEventListener('message', onChannelMessage);
    channel?.close();
    unlisten?.();
  };
}
