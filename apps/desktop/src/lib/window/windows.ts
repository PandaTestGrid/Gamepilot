/**
 * 多窗口支持（DESIGN.md §4.6）。
 *
 * 主窗口之外，任一栏都可以弹成独立窗口（典型用法：把「画面」丢到第二块屏，
 * 主窗口只留状态图与事件）。实现方式是 Tauri 多 WebView：
 *   Rust 侧 `open_pane_window(pane, deviceId)` → 新窗口 URL 带 `?pane=screen&device=dev-a`
 *   前端启动时读 query，只渲染那一栏。
 */
import { invoke } from '@tauri-apps/api/core';

import { devLog } from '@/lib/rpc';

export type PaneKind = 'screen' | 'graph' | 'events' | 'ai' | 'segmentation' | 'extension' | 'workflow';

export interface PaneQuery {
  readonly pane: PaneKind | null;
  readonly deviceId: string | null;
  /** `pane=ai` 时要打开的识别器名字（new = 新建） */
  readonly recLabel: string | null;
  readonly launch: 'splash' | 'main' | null;
  readonly extensionId?: string | null;
  readonly panelId?: string | null;
  /** `pane=workflow` 时对应的文档目录 */
  readonly workflowRoot?: string | null;
}

export interface LaunchQuery {
  readonly launch: 'splash' | 'main' | null;
}

function isTauri(): boolean {
  return typeof globalThis === 'object' && '__TAURI_INTERNALS__' in globalThis;
}

/** 给 UI 用：在 Tauri 里才弹独立窗口，浏览器预览时退回主窗口内的文档标签。 */
export function isTauriEnv(): boolean {
  return isTauri();
}

export async function openPaneWindow(pane: PaneKind, deviceId: string, recLabel?: string): Promise<void> {
  if (!deviceId.trim()) {
    throw new Error('打开独立窗口需要先选中一台设备');
  }
  if (!isTauri()) {
    // 浏览器里跑 `pnpm dev` 时没有 Tauri 环境：静默跳过，不影响布局预览
    return;
  }
  try {
    await invoke('open_pane_window', { pane, deviceId, recLabel: recLabel ?? null });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    devLog(`打开独立窗口失败: ${message}`);
    throw new Error(`无法打开独立窗口：${message}`, { cause: error });
  }
}

export function readPaneQuery(): PaneQuery {
  if (typeof window === 'undefined') {
    return { pane: null, deviceId: null, recLabel: null, launch: null };
  }
  const params = new URLSearchParams(window.location.search);
  const pane = params.get('pane');
  const launch = params.get('launch');
  return {
    pane: pane === 'screen' || pane === 'graph' || pane === 'events' || pane === 'ai' || pane === 'segmentation' || pane === 'extension' || pane === 'workflow' ? pane : null,
    deviceId: params.get('device'),
    recLabel: params.get('label'),
    ...(pane === 'extension' ? { extensionId: params.get('extension'), panelId: params.get('panel') } : {}),
    ...(pane === 'workflow' ? { workflowRoot: params.get('workflow') } : {}),
    launch: launch === 'splash' || launch === 'main' ? launch : null,
  };
}

/** 当前 WebView 是否是拆出来的工作流文档窗口（它不参与主窗口标签持久化）。 */
export function isDetachedWorkflowWindow(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  return new URLSearchParams(window.location.search).get('pane') === 'workflow';
}

export async function openWorkflowWindow(
  workflowRoot: string,
  title: string,
  deviceId?: string | null,
): Promise<void> {
  if (!workflowRoot.trim()) {
    throw new Error('工作流目录为空');
  }
  if (!isTauri()) {
    return;
  }
  try {
    await invoke('open_workflow_window', {
      workflowRoot,
      title,
      deviceId: deviceId ?? null,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    devLog(`打开工作流窗口失败: ${message}`);
    throw new Error(`无法打开工作流窗口：${message}`, { cause: error });
  }
}

export async function redockWorkflowWindow(workflowRoot: string): Promise<void> {
  if (!isTauri()) {
    return;
  }
  try {
    await invoke('redock_workflow_window', { workflowRoot });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    devLog(`收回工作流窗口失败: ${message}`);
    throw new Error(`无法收回工作流窗口：${message}`, { cause: error });
  }
}

/**
 * 关掉某个独立窗口（主窗口的「收回主窗口」用）。
 *
 * 由 Rust 关，而不是让独立窗口自己 `close()`：收回动作发生在**主窗口**里，
 * 它要关的是另一个 WebView。窗口销毁后 Rust 照常发 `pane-window-closed`，
 * 主窗口据此把 `windowed` 复位并恢复拉帧 —— 只有一处真源。
 */
export async function closePaneWindow(pane: PaneKind, deviceId: string, recLabel?: string): Promise<void> {
  if (!isTauri()) {
    return;
  }
  try {
    await invoke('close_pane_window', { pane, deviceId, recLabel: recLabel ?? null });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    devLog(`关闭独立窗口失败: ${message}`);
  }
}

/**
 * 当前 WebView 是不是「独立窗口」（`?pane=`）。主窗口返回 false。
 *
 * 结果按 `location.search` 缓存：生产里 URL 不会变（换窗口 = 新 WebView），
 * 而画面栏每帧都在渲染 —— 每帧解析一次 URLSearchParams 是白烧 CPU。
 * 按 search 串缓存（而不是模块级常量）是为了测试里能改 URL 重算。
 */
let paneCache: { search: string; pane: boolean } | null = null;

export function isPaneWindow(): boolean {
  const search = typeof window === 'undefined' ? '' : window.location.search;
  if (paneCache?.search !== search) {
    paneCache = { search, pane: readPaneQuery().pane !== null };
  }
  return paneCache.pane;
}

export function readLaunchQuery(): LaunchQuery {
  if (typeof window === 'undefined') {
    return { launch: null };
  }
  const launch = new URLSearchParams(window.location.search).get('launch');
  return { launch: launch === 'splash' || launch === 'main' ? launch : null };
}
