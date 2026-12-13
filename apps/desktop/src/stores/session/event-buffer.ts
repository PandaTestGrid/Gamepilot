/**
 * 引擎事件缓冲的跨模块句柄（**叶子模块**）。
 *
 * `session/engine-events.ts` 在 `init()` 时安装「丢弃 / 立即冲刷」两个函数；
 * `session/run-control.ts` 的 stopRun 需要在发停止请求前冲刷，避免旧事件晚到。
 * 放在叶子模块里是为了 engine-events 与 run-control 不互相 import。
 */

let discard: (() => void) | undefined;
let flush: (() => void) | undefined;

export function installPendingEventHandlers(handlers: {
  discard: () => void;
  flush: () => void;
}): void {
  discard = handlers.discard;
  flush = handlers.flush;
}

export function clearPendingEventHandlers(handlers: { discard: () => void; flush: () => void }): void {
  if (discard !== handlers.discard) {
    return;
  }
  discard = undefined;
  flush = undefined;
}

export function discardPendingEngineEvents(): void {
  discard?.();
}

export function flushPendingEngineEvents(): void {
  flush?.();
}
