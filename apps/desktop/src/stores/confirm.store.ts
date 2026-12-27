/**
 * 通用确认弹窗（AI 工具确认、外发同意共用）。
 *
 * 单条提示、按顺序排队；超时默认拒绝（false）；支持 AbortSignal 取消等待。
 */
import { create } from 'zustand';

export interface ConfirmOptions {
  readonly title: string;
  readonly message: string;
  readonly confirmLabel?: string;
  readonly cancelLabel?: string;
  readonly timeoutMs?: number;
}

export interface ConfirmPrompt {
  readonly id: number;
  readonly title: string;
  readonly message: string;
  readonly confirmLabel: string;
  readonly cancelLabel: string;
  readonly timeoutMs: number;
  /** 绝对时间戳（Date.now()），弹窗据此显示倒计时 */
  readonly deadline: number;
}

interface Pending {
  readonly prompt: ConfirmPrompt;
  readonly resolve: (ok: boolean) => void;
  timer: ReturnType<typeof setTimeout> | null;
  readonly signal?: AbortSignal;
  onAbort?: () => void;
  settled: boolean;
}

interface ConfirmState {
  readonly prompt: ConfirmPrompt | null;
  readonly answer: (ok: boolean) => void;
}

let seq = 1;
let active: Pending | null = null;
const queue: Pending[] = [];

export const useConfirmStore = create<ConfirmState>()(() => ({
  prompt: null,
  answer: (ok) => answerActive(ok),
}));

function detach(pending: Pending): void {
  if (pending.timer !== null) {
    clearTimeout(pending.timer);
    pending.timer = null;
  }
  if (pending.signal && pending.onAbort) {
    pending.signal.removeEventListener('abort', pending.onAbort);
  }
}

function settle(pending: Pending, ok: boolean): void {
  if (pending.settled) {
    return;
  }
  pending.settled = true;
  detach(pending);
  pending.resolve(ok);
}

function showNext(): void {
  while (active === null && queue.length > 0) {
    const next = queue.shift();
    if (!next || next.settled) {
      continue;
    }
    active = next;
    useConfirmStore.setState({ prompt: next.prompt });
    next.timer = setTimeout(() => {
      if (active === next) {
        answerActive(false);
      }
    }, next.prompt.timeoutMs);
  }
}

function answerActive(ok: boolean): void {
  const current = active;
  if (!current) {
    return;
  }
  active = null;
  useConfirmStore.setState({ prompt: null });
  settle(current, ok);
  showNext();
}

export function confirmAction(options: ConfirmOptions, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) {
    return Promise.resolve(false);
  }
  const timeoutMs = Math.max(1000, options.timeoutMs ?? 60_000);
  const prompt: ConfirmPrompt = {
    id: seq++,
    title: options.title,
    message: options.message,
    confirmLabel: options.confirmLabel ?? '确认',
    cancelLabel: options.cancelLabel ?? '取消',
    timeoutMs,
    deadline: Date.now() + timeoutMs,
  };
  return new Promise<boolean>((resolve) => {
    const pending: Pending = { prompt, resolve, timer: null, settled: false, signal };
    if (signal) {
      pending.onAbort = () => {
        if (active === pending) {
          answerActive(false);
          return;
        }
        const index = queue.indexOf(pending);
        if (index >= 0) {
          queue.splice(index, 1);
        }
        settle(pending, false);
      };
      signal.addEventListener('abort', pending.onAbort, { once: true });
    }
    queue.push(pending);
    showNext();
  });
}

/** 测试/急停兜底：拒绝当前弹窗并清空排队请求。 */
export function dismissAllConfirmations(): void {
  const pending = active ? [active, ...queue.splice(0)] : queue.splice(0);
  active = null;
  useConfirmStore.setState({ prompt: null });
  for (const item of pending) {
    settle(item, false);
  }
}
