/**
 * 引擎通信的基础设施：JSON-RPC 信封、引擎进程生命周期、通知订阅、诊断日志。
 *
 * 契约：docs/rpc.md —— JSON-RPC 2.0 over stdio，NDJSON 分帧。
 * 前端不直接读进程 stdout：Rust 侧负责收发与路由，这里只调用两个命令：
 *   - `engine_rpc`：发一个请求，等一个响应
 *   - `engine://event`：引擎主动推送的通知（engine.ready / engine.log / ...）
 *
 * 改契约时的顺序：engine/src/gamepilot/protocol.py → docs/rpc.md → `lib/rpc/` 下各域类型。
 */
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';

import { pushUiLog } from '@/lib/log-bus';

/** 与 engine/src/gamepilot/protocol.py 的 PROTOCOL_VERSION 必须一致。 */
export const PROTOCOL_VERSION = 3; // 3：模型类型改为显式登记 prompt/fixed（原 yoloe/detect），details 增加 registered，status 增加 modelRegistered

export interface EngineNotification {
  readonly method: string;
  readonly params: Record<string, unknown>;
}

/** 解析 JSON-RPC 错误信封，去掉异常类名前缀，供界面直接展示 message。 */
export function cleanErrorText(raw: string): string {
  const text = (raw ?? '').trim();
  const brace = text.indexOf('{');
  if (brace >= 0) {
    try {
      const parsed: unknown = JSON.parse(text.slice(brace));
      const message = (parsed as { message?: unknown } | null)?.message;
      if (typeof message === 'string' && message.trim()) {
        return `${text.slice(0, brace)}${stripPythonPrefix(message)}`.trim();
      }
    } catch {
      // 不是 JSON（消息里本来就带 `{`，比如"params 必须是对象"）：按原文处理
    }
  }
  return stripPythonPrefix(text);
}

function stripPythonPrefix(message: string): string {
  const prefixMatch = /^(引擎返回错误:\s*)(.*)$/.exec(message);
  if (prefixMatch) {
    return `${prefixMatch[1]}${stripPythonPrefix(prefixMatch[2]!)}`.trim();
  }
  let text = message.replace(/^[A-Za-z_][A-Za-z0-9_]*(?:Error|Exception|Warning):\s*/, '').trim();
  if (text.length >= 2 && text.startsWith("'") && text.endsWith("'")) {
    text = text.slice(1, -1).trim();
  }
  return text;
}

/**
 * 发一个 JSON-RPC 请求并等待响应。
 *
 * **错误在这里统一出口**：调用方 catch 到的永远是 message 已经清理过的 `Error`。
 * 以前 20 多处各写各的 `error instanceof Error ? error.message : String(error)`，
 * 谁也没拆信封 —— 所以修在这一处，而不是每个 catch 里各补一遍。
 */
export async function rpc<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  try {
    return await invoke<T>('engine_rpc', { method, params });
  } catch (error) {
    // cause 留着原始错误：文案给人看，原始信封给排查用（控制台里展开就能看到 code/data）
    throw new Error(cleanErrorText(error instanceof Error ? error.message : String(error)), {
      cause: error,
    });
  }
}

/** 拉起引擎 sidecar（幂等：已在运行则直接返回）。 */
export async function engineStart(): Promise<string> {
  return invoke<string>('engine_start');
}

/** 停止引擎 sidecar。 */
export async function engineStop(): Promise<void> {
  await invoke('engine_stop');
}

/** 订阅引擎通知，返回取消订阅函数。 */
export async function onEngineNotification(
  handler: (notification: EngineNotification) => void,
): Promise<UnlistenFn> {
  return listen<EngineNotification>('engine://event', (event) => {
    handler(event.payload);
  });
}

export interface PingResult {
  readonly pong: boolean;
  readonly version: string;
  readonly protocol: number;
  readonly ts: number;
}

/** 这台机器的运行环境快照（引擎 + adb 路径/版本、5037 占用、设备列表…）：跑不起来时先要它。 */
export function engineDiagnostics(): Promise<Record<string, unknown>> {
  return rpc<Record<string, unknown>>('engine.diagnostics', {});
}

/** 骨架自检用：确认「前端 → Rust → Python」三段链路通畅。 */
export function ping(): Promise<PingResult> {
  return rpc<PingResult>('engine.ping');
}

/**
 * 前端诊断日志 → 应用终端（`pnpm tauri dev` 的输出里带 `[ui]` 前缀）。
 *
 * 排查"引擎在推、界面没反应"这类问题时，这是唯一能从终端看到前端状态的手段。
 */
export function devLog(message: string): void {
  // 两条路：Tauri 应用日志（排查启动期问题）+ 界面日志抽屉（底部「日志」Tab 与引擎日志混排）
  pushUiLog('debug', 'ui', message);
  void invoke('dev_log', { message }).catch(() => undefined);
}

/** 统一的引擎通知订阅：按 method 分发，返回取消订阅函数。 */
export async function onEngineMessage(
  handler: (method: string, params: Record<string, unknown>) => void,
): Promise<UnlistenFn> {
  return listen<{ method: string; params: Record<string, unknown> }>('engine://event', (event) => {
    handler(event.payload.method, event.payload.params);
  });
}
