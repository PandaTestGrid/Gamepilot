/**
 * 会话传输层：拉帧 / 推流策略 / 解码探针 / 断线自动重连。
 *
 * 这些都是"引擎 ↔ 本窗口"的管道细节，和 store 的展示态解耦；读写 store 一律通过
 * `session/access.ts` 的运行时句柄（本模块不 import session.store，避免模块环）。
 */
import { devLog } from '@/lib/rpc';
import { fetchFrame, setStreamFps } from '@/lib/rpc';
import { FULL_PREVIEW, PREVIEW_FPS, type StreamPreview } from '@/lib/device/stream-policy';
import { useDeviceStore } from '@/stores/device.store';

import { sessionHandle, sessionHandleOrNull } from './access';

/** 每台设备一个拉帧定时器；framePollTick 是"当前已拉到的帧号"，避免重复拉取 */
const framePollers = new Map<string, ReturnType<typeof setInterval>>();
const framePollTick = new Map<string, number>();
/**
 * 本窗口要不要为这台设备拉帧（0 = 不拉）。
 *
 * 只关定时器是不够的：主路是 `engine.frame` 事件到达时立刻 `pullFrame`。
 * 画面弹到独立窗口后，主窗口必须连**事件主路**也停掉，否则同一路投屏
 * 仍会被两个 WebView 各解一遍（主窗口那块区域还留着旧画面）。
 * 没有条目 = 默认要（首次连接时不要误判成 0）。
 */
const framePollFps = new Map<string, number>();
/** 正在拉取的设备：事件驱动与定时兜底会撞在同一帧上，别叠成两次 IPC */
const framePullInFlight = new Map<string, symbol>();
// Epochs outlive pending promises: reconnecting the same identity must never
// accept bytes (or errors) returned by its previous transport session.
let transportEpoch = 0;
const deviceEpochs = new Map<string, number>();
/** 每台设备当前应用的推流策略（fps + 预览编码，避免重复发同样的 RPC） */
const streamPolicy = new Map<string, string>();
const reconnectingDevices = new Map<string, Promise<boolean>>();

export function stopFramePolling(deviceId: string): void {
  const timer = framePollers.get(deviceId);
  if (timer) {
    clearInterval(timer);
    framePollers.delete(deviceId);
  }
  framePollTick.delete(deviceId);
}

/**
 * 按需拉帧：只有引擎报了新帧号才去取字节，避免无谓的 IPC。
 *
 * 触发有两条路：`engine.frame` 事件到的那一刻（主路，延迟最小），
 * 以及定时器兜底（丢了事件也能自己追上）。
 */
export async function pullFrame(deviceId: string): Promise<void> {
  const session = sessionHandleOrNull();
  if (!session || framePollFps.get(deviceId) === 0) {
    return; // 会话没加载 / 这台设备的画面不在本窗口显示（已弹到独立窗口 / 不可见）
  }
  if (framePullInFlight.has(deviceId)) {
    // 上一帧还没回来。等它回来时 finally 里会看最新帧号再补一次，不用排队。
    return;
  }
  const state = session.getState();
  const meta = state.frames[deviceId];
  if (!meta || framePollTick.get(deviceId) === meta.index) {
    return;
  }
  const epoch = transportEpoch;
  const deviceEpoch = deviceEpochs.get(deviceId) ?? 0;
  const token = Symbol(deviceId);
  const isCurrent = (): boolean =>
    epoch === transportEpoch && deviceEpoch === (deviceEpochs.get(deviceId) ?? 0);
  framePullInFlight.set(deviceId, token);
  // 只有"真的拿到了字节"才允许在 finally 里补拉下一次：
  // 失败 / 拿到空字节时立刻补拉会变成死循环（每轮都失败、每轮都重试），
  // 也就是 e2e 里那个把 jsdom worker 撑到 OOM 的写法。
  let advanced = false;
  try {
    const buffer = await fetchFrame(deviceId);
    if (!isCurrent() || !session.getState().frames[deviceId]) return;
    if (!buffer) {
      devLog(`pull: 第 ${meta.index} 帧没拿到字节（引擎缓存为空？）`);
      return;
    }
    if (framePollTick.get(deviceId) === undefined) {
      devLog(`pull: 首次拉到第 ${meta.index} 帧 ${buffer.byteLength} 字节`);
    }
    advanced = true;
    framePollTick.set(deviceId, meta.index);
    const url = URL.createObjectURL(new Blob([buffer], { type: 'image/jpeg' }));
    verifyImage(url, meta.index);
    session.setState((current) => {
      const previous = current.frames[deviceId];
      if (!isCurrent() || !previous) {
        URL.revokeObjectURL(url);
        return current;
      }
      if (previous.imageUrl.startsWith('blob:')) {
        // 延迟回收：<img> 可能还没来得及加载完就换 src，
        // 立刻 revoke 会让浏览器拿不到数据 → 画面一直空白（30fps 下必然会撞上）
        const stale = previous.imageUrl;
        setTimeout(() => URL.revokeObjectURL(stale), 3000);
      }
      return { frames: { ...current.frames, [deviceId]: { ...previous, imageUrl: url } } };
    });
  } catch (error) {
    if (!isCurrent()) return;
    // 拉帧失败（引擎挂了/设备断开）不刷屏：停掉轮询，把原因交给错误条
    stopFramePolling(deviceId);
    session.setState({
      error: `拉取画面失败: ${error instanceof Error ? error.message : String(error)}`,
    });
  } finally {
    // An obsolete request must not clear the new session's in-flight guard.
    if (framePullInFlight.get(deviceId) === token) framePullInFlight.delete(deviceId);
    // 拉取期间又来了新帧：立刻补一次，别等下一个定时拍（否则帧率越高丢得越多）
    const latest = session.getState().frames[deviceId];
    if (isCurrent() && advanced && latest && framePollTick.get(deviceId) !== latest.index) {
      void pullFrame(deviceId);
    }
  }
}

/**
 * 用浏览器自己的解码器验一遍刚拉到的字节。
 *
 * 排查"字节到了但画面不出来"时，这一步能区分是**字节/解码问题**还是**渲染/布局问题**：
 * 能 onload 说明 <img> 一定能显示，问题就在布局或 store 选择器上。
 */
function verifyImage(url: string, index: number): void {
  // 只验前 3 帧：探针本身也要完整解码一次，30fps 下等于把解码开销翻倍（应用会卡）
  if (index > 3) {
    return;
  }
  const probe = new Image();
  probe.onload = () => {
    devLog(`pull: 第 ${index} 帧解码成功 ${probe.naturalWidth}x${probe.naturalHeight}`);
  };
  probe.onerror = () => devLog(`pull: 第 ${index} 帧解码失败（字节可能坏了）`);
  probe.src = url;
}

function fallbackUriForDeviceId(deviceId: string): string | null {
  if (deviceId.startsWith('android:')) {
    const rest = deviceId.slice('android:'.length);
    const [serial, physical] = rest.split(':');
    if (serial) {
      return physical
        ? `Android:///?serial=${encodeURIComponent(serial)}&physical=${encodeURIComponent(physical)}`
        : `Android:///?serial=${encodeURIComponent(serial)}`;
    }
  }
  return null;
}

/**
 * 引擎进程重启或会话丢失后，前端仍持有设备 URI 时自动重连会话；
 * 无法重连时把假「已连接」状态复位，避免界面一直报 `设备未连接: xxx`。
 */
export async function recoverDisconnectedSession(deviceId: string): Promise<boolean> {
  if (!deviceId) return false;
  const inflight = reconnectingDevices.get(deviceId);
  if (inflight) return inflight;
  const task = (async () => {
    try {
      const session = sessionHandle();
      const device = useDeviceStore.getState().devices.find((item) => item.id === deviceId);
      const uri =
        (device?.uri && device.uri.includes('://') ? device.uri : null) ?? fallbackUriForDeviceId(deviceId);
      if (!uri) {
        stopFramePolling(deviceId);
        streamPolicy.delete(deviceId);
        useDeviceStore.getState().disconnect(deviceId);
        session.setState((current) => ({ ready: { ...current.ready, [deviceId]: false } }));
        return false;
      }
      devLog(`session: 检测到引擎端设备未连接 (${deviceId})，正在自动重连 ${uri}`);
      return await session.getState().connect(deviceId, uri);
    } finally {
      reconnectingDevices.delete(deviceId);
    }
  })();
  reconnectingDevices.set(deviceId, task);
  return task;
}

export async function withDeviceSession<T>(deviceId: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.includes('设备未连接')) {
      const ok = await recoverDisconnectedSession(deviceId);
      if (ok) {
        return await fn();
      }
    }
    throw error;
  }
}

/**
 * 按需拉帧：间隔与"界面想看多少帧"一致，fps<=0 直接停（引擎那边同时停止推帧）。
 *
 * 主路是 `engine.frame` 事件（到达即拉）；这个定时器只是兜底 ——
 * 事件丢了也能自己追上。单画面 PREVIEW_FPS、多开每台 4~6fps、不可见 0fps。
 */
function startFramePolling(deviceId: string, fps = PREVIEW_FPS): void {
  const existing = framePollers.get(deviceId);
  if (existing) {
    clearInterval(existing);
    framePollers.delete(deviceId);
  }
  framePollTick.delete(deviceId);
  const effective = Math.max(0, fps);
  framePollFps.set(deviceId, effective);
  if (effective <= 0) {
    return;
  }
  framePollers.set(
    deviceId,
    setInterval(() => void pullFrame(deviceId), Math.max(50, Math.round(1000 / effective))),
  );
}

/** 应用推流策略：通知引擎 + 调整拉帧节奏 */
export function applyStreamPolicy(
  deviceId: string,
  fps: number,
  pollFps = fps,
  preview: StreamPreview = FULL_PREVIEW,
): void {
  startFramePolling(deviceId, pollFps);
  const session = sessionHandleOrNull();
  const key = `${fps}:${preview.maxWidth}:${preview.quality}`;
  if (!session || !session.getState().ready[deviceId] || streamPolicy.get(deviceId) === key) {
    return;
  }
  streamPolicy.set(deviceId, key);
  void setStreamFps(deviceId, fps, preview).catch((error: unknown) => {
    const msg = error instanceof Error ? error.message : String(error);
    devLog(`push: 设置推流帧率失败 ${msg}`);
    if (msg.includes('设备未连接')) {
      streamPolicy.delete(deviceId);
      void recoverDisconnectedSession(deviceId);
    }
  });
}

/** 这台设备彻底不要了（断开）：定时器 + 推流缓存一起清。 */
export function forgetDeviceTransport(deviceId: string): void {
  deviceEpochs.set(deviceId, (deviceEpochs.get(deviceId) ?? 0) + 1);
  framePullInFlight.delete(deviceId);
  stopFramePolling(deviceId);
  streamPolicy.delete(deviceId);
}

/** 引擎重启：清掉所有传输层缓存（定时器、帧号、推流策略、重连中标记）。 */
export function resetTransportState(): void {
  transportEpoch += 1;
  deviceEpochs.clear();
  for (const deviceId of [...framePollers.keys()]) {
    stopFramePolling(deviceId);
  }
  streamPolicy.clear();
  framePollFps.clear();
  framePollTick.clear();
  framePullInFlight.clear();
  reconnectingDevices.clear();
}
