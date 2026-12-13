/**
 * 识别器变更的跨窗口同步。
 *
 * AI 识别编辑器可以开在独立窗口（独立 WebView = 独立 store）。在那里保存后，
 * 只有那个窗口拿到了引擎回包里的新 graph，主窗口的内容浏览器还停在旧列表（重启才出现）。
 * 保存成功后广播一条消息，其它窗口收到就重新拉一次项目 graph。
 */
import { emit, listen } from '@tauri-apps/api/event';

const CHANNEL = 'gamepilot:recognizers-changed';
const SOURCE = Math.random().toString(36).slice(2);

interface Message {
  readonly source: string;
}

function isTauri(): boolean {
  return typeof globalThis === 'object' && '__TAURI_INTERNALS__' in globalThis;
}

function channel(): BroadcastChannel | null {
  return typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL);
}

/** 本窗口改了识别器：通知其它窗口刷新。 */
export function announceRecognizersChanged(): void {
  const message: Message = { source: SOURCE };
  const bc = channel();
  if (bc) {
    bc.postMessage(message);
    bc.close();
  }
  if (isTauri()) void emit(CHANNEL, message).catch(() => undefined);
}

/** 订阅其它窗口的识别器变更（自己发出的忽略）；同一变更可能经两条通道到达，短时间内合并。 */
export function subscribeRecognizersChanged(handler: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const receive = (message: unknown): void => {
    if ((message as Message | null)?.source === SOURCE) return;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      handler();
    }, 50);
  };
  const bc = channel();
  const onMessage = (event: MessageEvent): void => receive(event.data);
  bc?.addEventListener('message', onMessage);
  let unlisten: (() => void) | undefined;
  let disposed = false;
  if (isTauri()) {
    void listen<Message>(CHANNEL, (event) => receive(event.payload))
      .then((dispose) => {
        if (disposed) dispose();
        else unlisten = dispose;
      })
      .catch(() => undefined);
  }
  return () => {
    disposed = true;
    if (timer !== undefined) clearTimeout(timer);
    bc?.removeEventListener('message', onMessage);
    bc?.close();
    unlisten?.();
  };
}
