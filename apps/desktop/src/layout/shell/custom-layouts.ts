/**
 * 自定义布局（UE 的「加载布局 / 保存布局 / 移除布局」）：
 * 存两样东西——各分组的**比例**（layout-specs 的 LayoutPanels）和**面板显隐状态**
 * （左/中/右栏、模块栏、素材区、详情/控制台、调试抽屉当前 Tab）。
 *
 * 存 localStorage（纯前端偏好，不进工作区文件；失败就当没保存，不影响界面）。
 */
import type { LayoutPanels } from '@/layout/shell/layout-specs';
import type { DockTab } from '@/types';
import { HOME_DOCK_KEY } from './home-dock-layout';

/** 布局里与"哪些面板开着"有关的状态（比例在 sizes 里）。 */
export interface LayoutView {
  readonly leftPaneOpen: boolean;
  readonly editorPaneOpen: boolean;
  readonly rightPaneOpen: boolean;
  readonly materialOpen: boolean;
  readonly flowDockOpen: boolean;
  readonly flowDockTab: 'config' | 'console';
  readonly dockOpen: boolean;
  readonly dockTab: DockTab;
}

export interface SavedLayout {
  readonly sizes: Readonly<Record<string, LayoutPanels>>;
  readonly view: LayoutView;
  readonly savedAt: number;
  readonly homeDock?: unknown;
}

export type SavedLayouts = Readonly<Record<string, SavedLayout>>;

export const CUSTOM_LAYOUTS_KEY = 'gamepilot.custom-layouts.v1';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeSizes(value: unknown): Record<string, LayoutPanels> {
  if (!isRecord(value)) {
    return {};
  }
  const sizes: Record<string, LayoutPanels> = {};
  for (const [groupId, panels] of Object.entries(value)) {
    if (!isRecord(panels)) {
      continue;
    }
    const numbers: Record<string, number> = {};
    for (const [panelId, size] of Object.entries(panels)) {
      if (typeof size === 'number' && Number.isFinite(size)) {
        numbers[panelId] = size;
      }
    }
    if (Object.keys(numbers).length > 0) {
      sizes[groupId] = numbers;
    }
  }
  return sizes;
}

function normalizeView(value: unknown): LayoutView {
  const view = isRecord(value) ? value : {};
  return {
    leftPaneOpen: view.leftPaneOpen !== false,
    editorPaneOpen: view.editorPaneOpen !== false,
    rightPaneOpen: view.rightPaneOpen !== false,
    materialOpen: view.materialOpen !== false,
    flowDockOpen: view.flowDockOpen === true,
    // 旧版本存过 'config'（配置抽屉），现在详情在右栏：统一当控制台
    flowDockTab: 'console',
    dockOpen: view.dockOpen === true,
    dockTab: (view.dockTab as DockTab | undefined) ?? 'events',
  };
}

/** 读全部自定义布局；坏数据（历史版本/手改）逐条跳过，不整体崩。 */
export function loadSavedLayouts(): SavedLayouts {
  try {
    const raw = window.localStorage.getItem(CUSTOM_LAYOUTS_KEY);
    if (!raw) {
      return {};
    }
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) {
      return {};
    }
    const layouts: Record<string, SavedLayout> = {};
    for (const [name, entry] of Object.entries(parsed)) {
      if (!name.trim() || !isRecord(entry)) {
        continue;
      }
      layouts[name] = {
        sizes: normalizeSizes(entry.sizes),
        view: normalizeView(entry.view),
        savedAt: typeof entry.savedAt === 'number' ? entry.savedAt : 0,
        ...(entry.homeDock ? { homeDock: entry.homeDock } : {}),
      };
    }
    return layouts;
  } catch {
    return {};
  }
}

function writeSavedLayouts(layouts: SavedLayouts): boolean {
  try {
    window.localStorage.setItem(CUSTOM_LAYOUTS_KEY, JSON.stringify(layouts));
    return true;
  } catch {
    // 隐私模式/配额满：当没保存，界面继续用当前布局
    return false;
  }
}

/** 保存/覆盖一份布局；返回是否写成功。 */
export function saveSavedLayout(name: string, layout: Omit<SavedLayout, 'savedAt'>): boolean {
  const trimmed = name.trim();
  if (!trimmed) {
    return false;
  }
  const layouts = loadSavedLayouts();
  let homeDock: unknown;
  try {
    homeDock = JSON.parse(localStorage.getItem(HOME_DOCK_KEY) ?? 'null') as unknown;
  } catch {
    /* Optional layout. */
  }
  return writeSavedLayouts({
    ...layouts,
    [trimmed]: { ...layout, ...(homeDock ? { homeDock } : {}), savedAt: Date.now() },
  });
}

/** 删除一份布局；返回是否删到。 */
export function removeSavedLayout(name: string): boolean {
  const layouts = loadSavedLayouts();
  if (!(name in layouts)) {
    return false;
  }
  const next = { ...layouts };
  delete next[name];
  return writeSavedLayouts(next);
}

/** 「保存布局…」输入框的默认名字：布局 1、布局 2…（不与已有重名）。 */
export function defaultLayoutName(existing: readonly string[]): string {
  let index = existing.length + 1;
  while (existing.includes(`布局 ${index}`)) {
    index += 1;
  }
  return `布局 ${index}`;
}
