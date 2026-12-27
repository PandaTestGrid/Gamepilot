/**
 * ui 偏好的纯工具：类型、localStorage 读写、工作流标签/历史的序列化。
 *
 * 与 store 解耦（不 import zustand / 任何 store），方便 ui.store 与子模块共用。
 */
import { normalizeDeviceTab, type DeviceTabId } from '@/lib/device/device-kinds';
import {
  DEFAULT_GRID_PREVIEW,
  GRID_PREVIEW_CHOICES,
  type GridPreviewPreset,
} from '@/lib/device/stream-policy';
import { workflowRootKey } from '@/lib/workflow/workflow-root';
import { isDetachedWorkflowWindow } from '@/lib/window/windows';
/**
 * 素材区列表的筛选：
 * - `all`：全部识别器（默认，和以前一样）
 * - `hit`：只看这一帧命中的（`state !== 'idle'`）—— 识别器一多，"谁在命中"才是有用的信息
 */
export type MaterialFilter = 'all' | 'hit';

/**
 * 滑动录制方式（`SwipeStepFields` 顶部「方式」选择框；点对点只显示单次按钮，连续只显示连续按钮）：
 * - `single` = 单次滑动：起止点 + 时长，直线，不写轨迹；
 * - `track` = 连续滑动：额外记轨迹（弯线）与末端按住（推摇杆）。
 */
export type SwipeRecordMode = 'single' | 'track';

/**
 * 状态图节点大小：画布上的卡片尺寸档位（小/中/大）。
 *
 * 偏好存 ui store + localStorage。
 */
export type NodeScale = 'sm' | 'md' | 'lg';

export const NODE_SCALES: readonly NodeScale[] = ['sm', 'md', 'lg'];

export const NODE_SCALE_KEY = 'gamepilot.node-scale';

export function loadNodeScale(): NodeScale {
  try {
    const raw = window.localStorage.getItem(NODE_SCALE_KEY);
    return raw === 'sm' || raw === 'md' || raw === 'lg' ? raw : 'md';
  } catch {
    return 'md';
  }
}

/**
 * 多开网格的列数偏好。
 *
 * `auto`（默认）= 按可用宽度自动分列；数字 = 用户手动钉死几列。
 * 为什么需要手动：两台竖屏手机并排放在宽窗口里，自动算出的列数会偏保守；
 * 反过来，横屏电脑窗口（16:9）在窄栏里并排反而每格都被压扁。
 */
export type GridColumns = 'auto' | 1 | 2 | 3;
export const GRID_COLUMN_CHOICES: readonly GridColumns[] = ['auto', 1, 2, 3];

/**
 * 多设备画面的布局：
 * - `grid`：等分宫格（动态列数，原「多开」）
 * - `speaker`：演讲者 —— 当前设备大画面 + 底部其它设备缩略图
 * - `top`：顶部缩略图 —— 缩略图在上、当前设备大画面在下
 * - `side`：侧边缩略图 —— 当前设备大画面 + 右侧其它设备缩略图
 */
export type ScreenLayout = 'grid' | 'speaker' | 'top' | 'side';

export const SCREEN_LAYOUTS: readonly ScreenLayout[] = ['grid', 'speaker', 'top', 'side'];

export const SCREEN_LAYOUT_KEY = 'gamepilot.screen-layout';

export function loadScreenLayout(): ScreenLayout {
  try {
    const raw = window.localStorage.getItem(SCREEN_LAYOUT_KEY);
    return raw === 'speaker' || raw === 'top' || raw === 'side' ? raw : 'grid';
  } catch {
    return 'grid';
  }
}

export const GRID_COLUMNS_KEY = 'gamepilot.grid-columns';

export type { GridPreviewPreset } from '@/lib/device/stream-policy';

export const GRID_PREVIEW_KEY = 'gamepilot.grid-preview';

export function loadGridPreview(): GridPreviewPreset {
  try {
    const raw = window.localStorage.getItem(GRID_PREVIEW_KEY);
    return GRID_PREVIEW_CHOICES.includes(raw as GridPreviewPreset)
      ? (raw as GridPreviewPreset)
      : DEFAULT_GRID_PREVIEW;
  } catch {
    return DEFAULT_GRID_PREVIEW;
  }
}

export function loadGridColumns(): GridColumns {
  try {
    const raw = window.localStorage.getItem(GRID_COLUMNS_KEY);
    if (raw === 'auto') {
      return 'auto';
    }
    const value = Number(raw);
    return value === 1 || value === 2 || value === 3 ? value : 'auto';
  } catch {
    return 'auto';
  }
}

export const DEVICE_TAB_KEY = 'gamepilot.device-tab';

/**
 * 设备弹层的分类 Tab（关掉弹层再打开还在上次那一类）。
 *
 * 旧版本在 macOS 专用时期存过 `'mac'`：读到就迁移成通用的 `'window'`；
 * 未知值退化成 `'all'` —— 绝不能让界面落在一个不存在的分类上。
 */
export function loadDeviceTab(): DeviceTabId {
  try {
    return normalizeDeviceTab(window.localStorage.getItem(DEVICE_TAB_KEY));
  } catch {
    return 'all';
  }
}

const OPEN_WORKFLOW_TABS_KEY = 'gamepilot.open-workflow-tabs';
const LEGACY_OPEN_GRAPHS_KEY = 'gamepilot.open-graphs';
const WORKFLOW_HISTORY_KEY = 'gamepilot.workflow-history.v1';
const WORKFLOW_HISTORY_LIMIT = 40;

/** 打开过的工作流（中间开始页的「历史」）。和「当前开着的标签」分开：
 *  标签会被工作区清理掉，历史不会 —— 重启后仍然能看到最近去过哪几张图。 */
export interface WorkflowHistoryEntry {
  readonly root: string;
  /** epoch 毫秒 */
  readonly at: number;
}

function loadWorkflowHistory(): WorkflowHistoryEntry[] {
  try {
    const raw = window.localStorage.getItem(WORKFLOW_HISTORY_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.filter(
      (item): item is WorkflowHistoryEntry =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as Record<string, unknown>).root === 'string' &&
        typeof (item as Record<string, unknown>).at === 'number',
    );
  } catch {
    return [];
  }
}

/** 首次升级到这个版本时历史还是空的：用「上次开着的标签」播种，
 *  用户至少能立刻在开始页看到上次那几张图（时间未知 → 不显示相对时间）。 */
export function seedWorkflowHistory(): WorkflowHistoryEntry[] {
  const saved = loadWorkflowHistory();
  if (saved.length > 0) {
    return saved;
  }
  return loadOpenWorkflowTabs().map((root) => ({ root, at: 0 }));
}

export function saveWorkflowHistory(entries: readonly WorkflowHistoryEntry[]): void {
  if (isDetachedWorkflowWindow()) {
    return;
  }
  try {
    window.localStorage.setItem(WORKFLOW_HISTORY_KEY, JSON.stringify(entries));
  } catch {
    // 记不住就算了，本次会话内照常生效
  }
}

/** 把一次访问提到最前（同一个目录只留一条）。 */
export function withVisit(
  entries: readonly WorkflowHistoryEntry[],
  root: string,
  at: number,
): WorkflowHistoryEntry[] {
  const key = workflowRootKey(root);
  if (!key) {
    return [...entries];
  }
  return [{ root, at }, ...entries.filter((item) => workflowRootKey(item.root) !== key)].slice(
    0,
    WORKFLOW_HISTORY_LIMIT,
  );
}

export function loadOpenWorkflowTabs(): string[] {
  try {
    const raw =
      window.localStorage.getItem(OPEN_WORKFLOW_TABS_KEY) ??
      window.localStorage.getItem(LEGACY_OPEN_GRAPHS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

export function saveOpenWorkflowTabs(roots: readonly string[]): void {
  if (isDetachedWorkflowWindow()) {
    return;
  }
  try {
    window.localStorage.setItem(OPEN_WORKFLOW_TABS_KEY, JSON.stringify(roots));
  } catch {
    // 记不住就算了，本次会话内照常生效
  }
}
