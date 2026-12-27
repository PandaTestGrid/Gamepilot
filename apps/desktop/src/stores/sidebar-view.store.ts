import { create } from 'zustand';

export type SidebarView = 'workspace' | 'materials' | 'extensions' | 'training' | 'target-follow' | 'map';

/** 右栏图标页签默认顺序：素材排第二个。 */
export const DEFAULT_SIDEBAR_ORDER: readonly SidebarView[] = [
  'workspace',
  'materials',
  'extensions',
  'training',
  'target-follow',
  'map',
];
export const SIDEBAR_ORDER_STORAGE_KEY = 'gamepilot.right-sidebar.view-order.v1';

/** 只接受已知页签，去重并补齐缺失项；坏数据回落到默认顺序。 */
export function normalizeSidebarOrder(value: unknown): SidebarView[] {
  const known = new Set<string>(DEFAULT_SIDEBAR_ORDER);
  const next: SidebarView[] = [];
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === 'string' && known.has(item) && !next.includes(item as SidebarView)) {
        next.push(item as SidebarView);
      }
    }
  }
  for (const item of DEFAULT_SIDEBAR_ORDER) {
    if (!next.includes(item)) next.push(item);
  }
  return next;
}

/** 把 dragged 挪到 target 前面（after=false）或后面（after=true）。 */
export function reorderSidebarViews(
  order: readonly SidebarView[],
  dragged: SidebarView,
  target: SidebarView,
  after: boolean,
): SidebarView[] {
  if (dragged === target || !order.includes(dragged) || !order.includes(target)) return [...order];
  const without = order.filter((item) => item !== dragged);
  const targetIndex = without.indexOf(target);
  const insertAt = after ? targetIndex + 1 : targetIndex;
  const next = [...without.slice(0, insertAt), dragged, ...without.slice(insertAt)];
  return next.every((item, index) => item === order[index]) ? [...order] : next;
}

function loadSidebarOrder(): SidebarView[] {
  if (typeof window === 'undefined') return [...DEFAULT_SIDEBAR_ORDER];
  try {
    return normalizeSidebarOrder(JSON.parse(window.localStorage.getItem(SIDEBAR_ORDER_STORAGE_KEY) ?? 'null'));
  } catch {
    return [...DEFAULT_SIDEBAR_ORDER];
  }
}

function saveSidebarOrder(order: readonly SidebarView[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SIDEBAR_ORDER_STORAGE_KEY, JSON.stringify(order));
  } catch {
    // 存储不可用时只影响下次启动是否记得顺序。
  }
}

interface SidebarViewState {
  view: SidebarView;
  /** 图标栏与展开列表共用同一顺序。 */
  order: SidebarView[];
  select: (view: SidebarView) => void;
  moveView: (dragged: SidebarView, target: SidebarView, after: boolean) => void;
}

/** Sidebar navigation must not activate or close editor documents. */
export const useSidebarViewStore = create<SidebarViewState>((set, get) => ({
  view: 'workspace',
  order: loadSidebarOrder(),
  select: (view) => set({ view }),
  moveView: (dragged, target, after) => {
    const order = get().order;
    const next = reorderSidebarViews(order, dragged, target, after);
    if (next.length === order.length && next.every((item, index) => item === order[index])) return;
    saveSidebarOrder(next);
    set({ order: next });
  },
}));
