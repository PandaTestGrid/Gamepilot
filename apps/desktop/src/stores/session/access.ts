/**
 * 会话 store 的运行时访问点（**叶子模块：不 import 任何 store**）。
 *
 * 为什么需要它：`ui.store` 的录制/框选动作要读写会话状态，`device/ocr/graph/library/engine`
 * 也需要回读会话；如果它们直接 `import '@/stores/session.store'`，就会和
 * `session.store → 它们` 形成模块环（以前 `ui.store ↔ session.store` 就是这个环）。
 *
 * 现在改成单向：
 *   - `session.store` 在模块加载时把 `useSessionStore` 注册进来；
 *   - 其它 store 只 import 本文件，通过 `sessionHandleOrNull()` 访问。
 *
 * 失败容忍：独立使用某个 store（单测里只 import 它）时句柄可能还没注册，
 * 调用方一律用 `sessionHandleOrNull()` 并给出空态回退，不要抛错。
 */
import type { RecordDraft } from '@/types';

import type { SessionGet, SessionSet, SessionState } from './types';

export interface SessionHandle {
  readonly getState: SessionGet;
  readonly setState: SessionSet;
  /** 带「设备未连接」自动重连重试的调用包装（实现在 session/transport.ts）。 */
  readonly withDeviceSession: <T>(deviceId: string, call: () => Promise<T>) => Promise<T>;
}

let handle: SessionHandle | null = null;

export function registerSessionHandle(value: SessionHandle): void {
  handle = value;
}

/** 已注册的会话句柄；session.store 还没加载时返回 null（调用方负责回退）。 */
export function sessionHandleOrNull(): SessionHandle | null {
  return handle;
}

/** 确认会话已加载的调用方用这个（抛错信息能直接指向"忘了 import session.store"）。 */
export function sessionHandle(): SessionHandle {
  if (!handle) {
    throw new Error('session.store 尚未加载：请先 import "@/stores/session.store"');
  }
  return handle;
}

/**
 * 便捷读：当前工作流目录（没有工作流 / 会话没加载都返回空串）。
 * 供 ui/device 等模块复用，避免各写一遍 `?.currentWorkflow?.root ?? ''`。
 */
export function currentWorkflowRootOrEmpty(): string {
  return handle?.getState().currentWorkflow?.root ?? '';
}

/** 便捷写：错误条（会话没加载时静默丢弃 —— 没有界面可提示）。 */
export function reportSessionError(message: string | null): void {
  handle?.setState({ error: message });
}

/** 便捷调：`record(deviceId, draft)`；会话没加载时 resolve 掉（等同没录）。 */
export async function recordWithSession(deviceId: string, draft: RecordDraft): Promise<void> {
  await handle?.getState().record(deviceId, draft);
}

export type { SessionSet, SessionState };
