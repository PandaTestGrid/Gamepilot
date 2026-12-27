/** 设备与会话：扫描/连接、画面帧、手动控制、本机窗口、模板截图。 */
import { invoke } from '@tauri-apps/api/core';

import type { DeviceCapabilities, DeviceKind, TraceEventType } from '@/types';

import { type GraphPayload } from './graph';
import { rpc } from './transport';

/** 引擎侧 `device.list` 的返回项（对应 engine/src/gamepilot/devices/base.py::DeviceInfo）。 */
export interface DeviceInfoPayload {
  readonly id: string;
  readonly uri: string;
  readonly name: string;
  readonly kind: string;
  readonly status: string;
  readonly serial: string | null;
  readonly model: string | null;
  readonly product: string | null;
  readonly resolution: readonly [number, number] | null;
  readonly error: string | null;
  readonly suggestedFix: string | null;
  /** iOS 为 USB / Network；Android 为 adb 序列号推断（界面用 isWirelessDevice）。 */
  readonly connection?: string | null;
  readonly capabilities?: DeviceCapabilities;
}

export interface DeviceScanError {
  readonly provider: string;
  readonly message: string;
}

export interface DeviceListResult {
  readonly devices: readonly DeviceInfoPayload[];
  readonly errors: readonly DeviceScanError[];
  /** 这些设备的首次多屏详情尚未就绪，不能把附屏缺席当作已关闭。 */
  readonly pendingAndroidSerials?: readonly string[];
}

/** `device.list.changed`：设备上下线、授权状态或后台详情变化，重新读取列表。 */
export interface DeviceListChangedPayload {
  readonly provider: 'android' | 'ios' | 'macos' | 'windows';
}

/** 扫描可用设备（adb 真机/模拟器 + iOS + Windows/macOS 本机窗口）。scan=false 时不扫描，直接返回空列表。 */
export function listDevices(scan = true): Promise<DeviceListResult> {
  return rpc<DeviceListResult>('device.list', { scan });
}

export interface AdbRestartResult {
  readonly adbPath: string;
  readonly disconnectedDeviceIds: readonly string[];
}

/** 重启引擎实际使用的 ADB 服务；会断开 Android 会话，不影响 iOS / 本机窗口。 */
export function restartAdb(): Promise<AdbRestartResult> {
  return rpc<AdbRestartResult>('device.adb.restart', {});
}

export interface ConnectResult {
  readonly deviceId: string;
  readonly resolution: readonly [number, number];
  /** Android：scrcpy（H.264）| dvt（iOS）| quartz（macOS 窗口） */
  readonly channel: string;
  readonly linkNote: string;
  readonly capturePaused?: boolean;
  readonly graph: GraphPayload;
  /** 人类可读的名字（iOS 型号 / macOS 窗口标题）；界面用它显示设备条目 */
  readonly name?: string;
  /** 设备类型（ios / windows / …），界面用来选对图标与文案 */
  readonly kind?: DeviceKind;
  readonly capabilities?: DeviceCapabilities;
}

/** 引擎推送的一帧画面（engine.frame 通知）。 */
export interface FramePayload {
  readonly deviceId: string;
  readonly index: number;
  readonly ts: number;
  readonly resolution: readonly [number, number];
  readonly node: string | null;
  readonly pending: string | null;
  readonly activeStepIds?: readonly string[];
  readonly tick: number;
  readonly fps: number;
  readonly captureMs: number;
  /** 权威运行快照；旧引擎没有这些字段，不能把缺省当成停止。 */
  readonly workflowRoot?: string;
  readonly running?: boolean;
  readonly runningWorkflowRoots?: readonly string[];
  readonly runRevision?: number;
  readonly detections: ReadonlyArray<{
    label: string;
    rect: readonly [number, number, number, number];
    score: number;
    source: string;
    state: 'confirmed' | 'pending' | 'idle';
    /** AI 识别命中的模型类别名（label 是识别器名，不代表类别）；模板/颜色/OCR 没有 */
    class?: string;
    /** 有多个同分且位置不同的候选（全屏搜索）：界面提示；步骤可配「多目标」策略 */
    ambiguous?: boolean;
    /** 同一识别器的全部不同命中（只有一个命中时引擎不发这个字段） */
    candidates?: ReadonlyArray<readonly [number, number, number, number]>;
    /** 与 candidates 对齐的模型类别名（AI 多目标时逐框显示；模板等没有） */
    candidateClasses?: readonly string[];
    /** 与 candidates 对齐的分数 */
    candidateScores?: readonly number[];
  }>;
  /** 只有老引擎会塞在事件里；新引擎的帧走 `fetchFrame`（原始字节） */
  readonly jpeg?: string;
}

/** 引擎推送的状态机事件（engine.event 通知）。 */
export interface EngineEventPayload {
  readonly deviceId: string;
  readonly seq: number;
  readonly ts: number;
  readonly type: TraceEventType;
  readonly node: string | null;
  readonly edge: string | null;
  readonly message: string;
  readonly extra?: {
    readonly loops?: ReadonlyArray<{
      readonly stepId: string;
      readonly current: number;
      readonly total: number;
    }>;
    /** 其余是引擎上报的调试字段：index / kind / params / durationMs / score / matchedRect / retry … */
    readonly [key: string]: unknown;
  };
  /** 这份事件属于哪条工作流（多 Tab 同时跑时用来过滤高亮） */
  readonly workflowRoot?: string;
}

export interface DeviceNotificationPayload {
  readonly deviceId: string;
  readonly uri?: string;
  readonly name?: string;
  readonly kind?: DeviceKind;
  readonly capabilities?: DeviceCapabilities;
  readonly phase?: string;
  readonly resolution?: readonly [number, number];
  readonly channel?: string;
  readonly linkNote?: string;
  readonly capturePaused?: boolean;
  readonly error?: string;
  readonly graph?: GraphPayload;
}

/**
 * 拉取某台设备的最新一帧 JPEG（原始字节）。
 *
 * 帧走按需拉取；事件只带元数据，避免大体积 base64 挤满 IPC。
 */
export async function fetchFrame(deviceId: string): Promise<ArrayBuffer | null> {
  // 首选：原始字节（Tauri binary IPC → ArrayBuffer）
  try {
    const data = await invoke<ArrayBuffer | Uint8Array | number[]>('engine_frame', { deviceId });
    if (data instanceof ArrayBuffer && data.byteLength > 0) {
      return data;
    }
    if (data instanceof Uint8Array && data.byteLength > 0) {
      return data.slice().buffer;
    }
    if (Array.isArray(data) && data.length > 0) {
      return new Uint8Array(data).buffer;
    }
  } catch {
    // 某些平台把二进制响应序列化成别的形状：落到 base64 兜底
  }
  const text = await invoke<string>('engine_frame_base64', { deviceId });
  if (typeof text !== 'string' || text.length === 0) {
    return null;
  }
  const binary = atob(text);
  const buffer = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    buffer[index] = binary.charCodeAt(index);
  }
  return buffer.buffer;
}

/**
 * 取最新帧的 base64 版本（兜底路径）。
 *
 * 正常走 `fetchFrame` 的原始字节；只有在 blob URL 渲染失败时才用这条，
 * 换来的是"一定能显示"（data URL 不涉及对象 URL 生命周期）。
 */
export async function fetchFrameDataUrl(deviceId: string): Promise<string | null> {
  const text = await invoke<string>('engine_frame_base64', { deviceId });
  if (typeof text !== 'string' || text.length === 0) {
    return null;
  }
  return `data:image/jpeg;base64,${text}`;
}

/**
 * 实时触控：一次一个事件（down/move/up），坐标是**相对画面**的归一化值。
 *
 * 拖动时前端会连续发 move，而不是松手后合成一次滑动 —— 这样手机上的滑动才是
 * 跟手的（合成滑动看起来是"延迟一下跳过去"）。
 */
export function deviceTouch(
  deviceId: string,
  phase: 'down' | 'move' | 'up',
  x: number,
  y: number,
  owner?: string,
): Promise<unknown> {
  return rpc('device.touch', { deviceId, phase, x, y, ...(owner ? { owner } : {}) });
}

/** 手动控制：归一化坐标轻触 */
export function deviceTap(
  deviceId: string,
  x: number,
  y: number,
  owner?: string,
  button?: 'left' | 'right',
): Promise<unknown> {
  return rpc('device.tap', {
    deviceId,
    x,
    y,
    ...(owner ? { owner } : {}),
    ...(button && button !== 'left' ? { button } : {}),
  });
}

/** 手动控制：归一化坐标滑动 */
export function deviceSwipe(
  deviceId: string,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  durationMs: number,
  owner?: string,
): Promise<unknown> {
  return rpc('device.swipe', { deviceId, x1, y1, x2, y2, durationMs, ...(owner ? { owner } : {}) });
}

/** 手动控制：在归一化坐标处滚动鼠标滚轮，deltaY 为正向上滚。 */
export function deviceScroll(
  deviceId: string,
  x: number,
  y: number,
  deltaX: number,
  deltaY: number,
  owner?: string,
): Promise<unknown> {
  return rpc('device.scroll', { deviceId, x, y, deltaX, deltaY, ...(owner ? { owner } : {}) });
}

/** 手动文字输入：转发到设备输入框（ADB text / 本机窗口输入） */
export function deviceText(deviceId: string, text: string, owner?: string): Promise<unknown> {
  return rpc('device.text', { deviceId, text, ...(owner ? { owner } : {}) });
}

export interface UiControlElement {
  readonly role: string;
  readonly name?: string;
  readonly id?: string;
  readonly interactive: boolean;
  readonly password?: boolean;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export function deviceUiSnapshot(deviceId: string): Promise<{
  supported: boolean;
  strategy?: string;
  elements: UiControlElement[];
}> {
  return rpc('device.ui.snapshot', { deviceId });
}

/** 手动控制：功能键（back / home / recents / power / volume_up / volume_down） */
export function deviceKey(deviceId: string, key: string, owner?: string): Promise<unknown> {
  return rpc('device.key', { deviceId, key, ...(owner ? { owner } : {}) });
}

export interface DeviceKeyboardEvent {
  readonly atMs: number;
  readonly phase: 'down' | 'up';
  readonly key?: string;
  readonly keycode?: number;
}

export function deviceKeyboard(
  deviceId: string,
  events: readonly DeviceKeyboardEvent[],
  owner?: string,
): Promise<unknown> {
  return rpc('device.keyboard', { deviceId, events, ...(owner ? { owner } : {}) });
}

/** 只读：把当前 Windows 窗口的归一化坐标换算成桌面屏幕像素。 */
export function devicePoint(deviceId: string, x: number, y: number): Promise<{ x: number; y: number }> {
  return rpc<{ x: number; y: number }>('device.point', { deviceId, x, y });
}

/** AI 输入租约：由引擎裁决；任何手动输入都会立即撤销该 owner。 */
export function acquireAgentControl(deviceId: string, owner: string, pointerSession?: string): Promise<unknown> {
  return rpc('device.control.acquire', { deviceId, owner, ...(pointerSession ? { pointerSession } : {}) });
}

export function endAgentPointer(deviceId: string, owner: string): Promise<unknown> {
  return rpc('device.control.pointer.end', { deviceId, owner });
}

export type HeldKeyOp = 'down' | 'up' | 'set' | 'heartbeat';

export function deviceHeldKeys(deviceId: string, owner: string, op: HeldKeyOp, keys: string[]): Promise<{ heldKeys: string[] }> {
  return rpc('device.keyboard.hold', { deviceId, owner, op, keys });
}

export function cancelAgentControl(deviceId: string, owner: string): Promise<unknown> {
  return rpc('device.control.cancel', { deviceId, owner });
}

export function releaseAgentControl(deviceId: string, owner: string): Promise<unknown> {
  return rpc('device.control.release', { deviceId, owner });
}

/** Android scrcpy：复制手机选中文本并读取手机剪贴板。 */
export function copyAndroidClipboard(deviceId: string): Promise<{ text: string }> {
  return rpc('device.clipboard.copy', { deviceId });
}

/** Android scrcpy：改变实体屏幕供电状态，不发送锁屏电源键。 */
export function setAndroidScreenPower(deviceId: string, on: boolean): Promise<{ ok: boolean }> {
  return rpc('device.screenPower', { deviceId, on });
}

/** 释放该设备所有实时输入 owner 的触点/按键（卡键兜底；不会中断会话）。 */
export function releaseAllInput(deviceId: string): Promise<unknown> {
  return rpc('device.release', { deviceId });
}

/**
 * 告诉引擎这台设备界面要看多少帧（0 = 先别推）。
 *
 * 引擎的截图、识别、状态机照常跑，只是不再编码 JPEG 推给界面：
 * 多设备同时投屏时，这是最大的一笔开销（每帧 60~143KB，14fps 就是 1~2MB/s）。
 */
export function setStreamFps(
  deviceId: string,
  fps: number,
  preview?: { readonly maxWidth: number; readonly quality: number },
): Promise<unknown> {
  return rpc('device.stream', {
    deviceId,
    fps,
    ...(preview ? { maxWidth: preview.maxWidth, quality: preview.quality } : {}),
  });
}

export function connectDevice(uri: string): Promise<ConnectResult> {
  return rpc<ConnectResult>('device.connect', { uri });
}

export async function disconnectDevice(deviceId: string): Promise<void> {
  await rpc('device.disconnect', { deviceId });
}

/**
 * `window.list` 返回的一个本机窗口（跨平台统一模型）。
 *
 * Windows 的 `handle` 就是 `EnumWindows` 给的 `HWND`，macOS 的 `handle` 是
 * `kCGWindowNumber`。每项都带 `uri` / `deviceId`：界面点一行直接
 * `device.connect { uri }`，不需要自己拼。
 */
export interface WindowInfo {
  readonly handle: number;
  /** Windows 的 HWND；macOS 没有这个字段 */
  readonly hwnd?: number;
  readonly pid: number;
  /** Windows 进程名（`Game.exe`）；macOS 没有这个字段 */
  readonly process?: string;
  readonly app: string;
  readonly title: string;
  /** Windows 窗口类名（`UnityWndClass` / `UnrealWindow`） */
  readonly class?: string;
  readonly className?: string;
  readonly label: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly clientWidth?: number;
  readonly clientHeight?: number;
  /** 最小化窗口可能抓到黑屏 */
  readonly minimized?: boolean;
  /** 目标可能以管理员权限运行（普通权限的输入会被 UIPI 拦下） */
  readonly protected?: boolean;
  /** 直接可连的 URI（`Windows:///?hwnd=<十进制>` / `Mac:///?window=<句柄>`） */
  readonly uri: string;
  /** 已连接集合用的设备 id（`windows:6698742` / `macos:89`） */
  readonly deviceId: string;
}

export interface WindowListResult {
  /** `win32` / `darwin` / 其它（非 Windows/macOS 平台） */
  readonly platform: string;
  readonly allowed: boolean;
  readonly note: string;
  readonly windows: readonly WindowInfo[];
}

/**
 * 本机窗口列表（Windows / macOS 统一入口，界面「本机窗口」Tab 用它）。
 *
 * `includeOwn` 默认 false：不列 GamePilot 自己的窗口，避免用户把自己的画面接成设备。
 */
export function windowList(includeOwn = false): Promise<WindowListResult> {
  return rpc<WindowListResult>('window.list', { includeOwn });
}

/** `window.pick`：等在屏幕上点一个窗口（Windows），超时返回 window=null。 */
export interface WindowPickResult {
  readonly platform: string;
  readonly allowed: boolean;
  readonly window: WindowInfo | null;
  readonly note: string;
}

export function windowPick(timeoutMs = 15000): Promise<WindowPickResult> {
  return rpc<WindowPickResult>('window.pick', { timeoutMs });
}

/** 模板截图（识别器录的是什么，界面要显示出来） */
export interface TemplateImage {
  readonly label: string;
  readonly mode: string;
  readonly width?: number;
  readonly height?: number;
  readonly png: string;
}

export function templateImage(label: string, grayscale = false, workflowRoot?: string): Promise<TemplateImage> {
  return rpc<TemplateImage>('template.image', {
    label,
    grayscale,
    ...(workflowRoot ? { workflowRoot } : {}),
  });
}
