/**
 * 可拖拽布局的登记处：**"哪些区域能拖、拖完记在哪"只写在这里**。
 *
 * 界面里每个能拖的区域都是一个 `react-resizable-panels` 的 Group：
 *   - 主壳三栏（画面 / 状态图 / 右栏）→ 横向拖，改**宽度**
 *   - 栏内（画面·素材区、事件·识别器、画布·编辑器）→ 纵向拖，改**高度**
 * 两件事用的是同一套机制，所以"上下也能拖"是默认能力，不是某个面板的特例。
 *
 * 这里集中三件事，避免默认比例散落在各个组件里：
 *   1. 面板 id + 默认比例（`恢复默认布局` / 预设要用同一份数字）
 *   2. localStorage 记忆（`useDefaultLayout` 的 key 就是 `react-resizable-panels:<id>`）
 *   3. 预设与恢复默认：Group 的布局是库内部状态，只能走命令式 `setLayout`
 *
 * 注意：预设是"整组替换"，`setLayout` 会校验 key 数量与面板数一致，
 * 所以每组的面板 id 必须写全（少一个会抛错，多一个也会）。
 */
import type { Layout } from 'react-resizable-panels';

/** 一组面板的目标比例：panelId → 百分比（0~100，加起来 100）。 */
export type LayoutPanels = Readonly<Record<string, number>>;

export interface LayoutSpec {
  /** 同时是 localStorage key 与 Group 的 DOM id */
  readonly id: string;
  /** 面板 id 必须与组件里 <Panel id> 完全一致 */
  readonly panels: LayoutPanels;
}

/** 主壳三栏：画面 34 / 状态图 40 / 右栏 26（DESIGN.md §4.1） */
export const SHELL_LAYOUT: LayoutSpec = {
  id: 'gamepilot.layout.v1',
  panels: { screen: 34, graph: 40, right: 26 },
};

/** 主区 / 右侧 AI 会话栏（打开会话时才用这一组） */
export const CHAT_LAYOUT: LayoutSpec = {
  id: 'gamepilot.layout.chat.v1',
  panels: { main: 78, chat: 22 },
};

/** 画面栏：实时画面 70 / 素材区 30 */
export const SCREEN_LAYOUT: LayoutSpec = {
  id: 'gamepilot.layout.screen.v1',
  panels: { view: 70, materials: 30 },
};

/** 状态图栏：画布 80 / 编辑区 20（点节点展开；没选中时自动收起） */
export const GRAPH_LAYOUT: LayoutSpec = {
  id: 'gamepilot.layout.graph.v2',
  panels: { canvas: 80, editor: 20 },
};

/**
 * 工作流画布内：左侧模块栏 / 右侧画布区。
 *
 * 模块栏（Palette）回到工作流画布的左侧（UE 的 Palette 位置）；按像素宽，
 * 不随画面|画布分隔线缩放。百分比只给布局记忆/setLayout 当占位。
 */
export const GRAPH_PALETTE_LAYOUT: LayoutSpec = {
  id: 'gamepilot.layout.graph.palette.v2',
  panels: { palette: 14, workspace: 86 },
};

/** 工作流左右分屏（两个打开的标签并排） */
export const GRAPH_SPLIT_LAYOUT: LayoutSpec = {
  id: 'gamepilot.layout.graph.split.v1',
  panels: { primary: 50, secondary: 50 },
};

/**
 * 工作流画布内：画布 / 右侧模块详情。
 *
 * 详情属于工作流：选中模块时在画布右侧展开（不选时收起，画布占满）；
 * 按像素宽，拖左侧分隔线改宽度。
 */
export const GRAPH_DETAILS_LAYOUT: LayoutSpec = {
  id: 'gamepilot.layout.graph.details.v1',
  panels: { canvas: 72, details: 28 },
};

/**
 * Jev 面板：上（积木区）/ 下（决策日志，可折叠）。
 */
export const JEV_LAYOUT: LayoutSpec = {
  id: 'gamepilot.layout.jev.v1',
  panels: { main: 76, log: 24 },
};

/**
 * Jev 积木区：左模块 / 画布 / 右详情。
 *
 * 模块栏和详情都按像素宽；详情没有选中积木时收起，画布占满。
 */
export const JEV_ROW_LAYOUT: LayoutSpec = {
  id: 'gamepilot.layout.jev.row.v1',
  panels: { palette: 14, canvas: 64, inspector: 22 },
};

/**
 * 主区 / 底部抽屉：74 / 26。
 *
 * 底栏除了调试信息（事件流/日志/控制台/运行记录），还接着 UE 的 Content Browser：
 * 「资产」Tab 里就是工作区 / 工作流树，所以默认高度比纯调试抽屉高一点。
 */
export const DOCK_LAYOUT: LayoutSpec = {
  id: 'gamepilot.layout.dock.v1',
  panels: { main: 74, dock: 26 },
};

/** AI 识别弹窗：主区 / 时间轴抽屉（同一套拖拽 + 记忆） */
export const YOLO_LAYOUT: LayoutSpec = {
  id: 'gamepilot.layout.yolo.v1',
  panels: { main: 74, dock: 26 },
};

/** AI 识别弹窗主区：画面 / 识别器配置 */
export const YOLO_COLUMNS: LayoutSpec = {
  id: 'gamepilot.layout.yolo.columns.v1',
  panels: { canvas: 70, config: 30 },
};

/**
 * 斗地主辅助（离线扩展）：左边画面树 / 右边「识别 · 模板 · 牌局」面板。
 *
 * 扩展运行在宿主面板里，宽度从 280px 到整窗不等，所以横排和窄排各一套记忆：
 * 窄的时候（< 700px）改成上下两块，见 `DOUZERO_NARROW_LAYOUT`。
 */
export const DOUZERO_LAYOUT: LayoutSpec = {
  id: 'gamepilot.layout.douzero.v1',
  panels: { stage: 76, side: 24 },
};

/** 画面树内部：截图在上，模型输出（建议 / 候选评分 / 底牌）在图片下方。 */
export const DOUZERO_STAGE_LAYOUT: LayoutSpec = {
  id: 'gamepilot.layout.douzero.stage.v1',
  panels: { screen: 82, model: 18 },
};

/** 窄容器：画面树在上、侧栏在下。 */
export const DOUZERO_NARROW_LAYOUT: LayoutSpec = {
  id: 'gamepilot.layout.douzero.narrow.v1',
  panels: { stage: 66, side: 34 },
};

/** 窄容器的画面树：截图仍在上，模型输出在下。 */
export const DOUZERO_NARROW_STAGE_LAYOUT: LayoutSpec = {
  id: 'gamepilot.layout.douzero.narrow.stage.v1',
  panels: { screen: 64, model: 36 },
};

/**
 * 中国象棋辅助（离线扩展）：左边棋盘 / 右边「分析 · 局面」面板。
 *
 * 与斗地主一样会被塞进窄右栏，所以横排和窄排各记一套比例：
 * 窄的时候（< 700px）改成上下两块，见 `PIKAFISH_NARROW_LAYOUT`。
 */
export const PIKAFISH_LAYOUT: LayoutSpec = {
  id: 'gamepilot.layout.pikafish.v1',
  panels: { board: 68, side: 32 },
};

/** 窄容器：棋盘在上、侧栏在下。 */
export const PIKAFISH_NARROW_LAYOUT: LayoutSpec = {
  id: 'gamepilot.layout.pikafish.narrow.v1',
  panels: { board: 62, side: 38 },
};

/** 五子棋辅助：布局和中国象棋辅助一致，比例各记一套。 */
export const GOMOKU_LAYOUT: LayoutSpec = {
  id: 'gamepilot.layout.gomoku.v1',
  panels: { board: 68, side: 32 },
};

export const GOMOKU_NARROW_LAYOUT: LayoutSpec = {
  id: 'gamepilot.layout.gomoku.narrow.v1',
  panels: { board: 62, side: 38 },
};

/** 围棋辅助：布局和五子棋辅助一致，比例各记一套。 */
export const GO_LAYOUT: LayoutSpec = {
  id: 'gamepilot.layout.go.v1',
  panels: { board: 68, side: 32 },
};

export const GO_NARROW_LAYOUT: LayoutSpec = {
  id: 'gamepilot.layout.go.narrow.v1',
  panels: { board: 62, side: 38 },
};


export interface LayoutPreset {
  readonly id: string;
  readonly name: string;
  readonly note: string;
  /** LayoutSpec.id → 该组的面板比例（必须写全该组的所有面板） */
  readonly groups: Readonly<Record<string, LayoutPanels>>;
}

/** 一键预设：调布局不用一根一根线去拖。点一下立刻生效并记住。 */
export const LAYOUT_PRESETS: readonly LayoutPreset[] = [
  {
    id: 'balanced',
    name: '均衡（默认）',
    note: '三栏 34/40/26 · 画面与素材区 70/30',
    groups: {
      [SHELL_LAYOUT.id]: SHELL_LAYOUT.panels,
      [SCREEN_LAYOUT.id]: SCREEN_LAYOUT.panels,
      [GRAPH_LAYOUT.id]: GRAPH_LAYOUT.panels,
      [DOCK_LAYOUT.id]: DOCK_LAYOUT.panels,
    },
  },
  {
    id: 'screen',
    name: '画面优先',
    note: '画面栏最宽、画面最高（素材区压到最下面）',
    groups: {
      [SHELL_LAYOUT.id]: { screen: 52, graph: 28, right: 20 },
      [SCREEN_LAYOUT.id]: { view: 84, materials: 16 },
      [DOCK_LAYOUT.id]: { main: 90, dock: 10 },
    },
  },
  {
    id: 'graph',
    name: '状态图优先',
    note: '画布最大，事件与识别器让位',
    groups: {
      [SHELL_LAYOUT.id]: { screen: 26, graph: 52, right: 22 },
      [GRAPH_LAYOUT.id]: { canvas: 78, editor: 22 },
      [SCREEN_LAYOUT.id]: { view: 62, materials: 38 },
      [DOCK_LAYOUT.id]: { main: 86, dock: 14 },
    },
  },
  {
    id: 'debug',
    name: '调试优先（抽屉最大）',
    note: '底部抽屉拉开一半：事件流 / 日志 / 控制台一起盯',
    groups: {
      [SHELL_LAYOUT.id]: { screen: 32, graph: 42, right: 26 },
      [DOCK_LAYOUT.id]: { main: 52, dock: 48 },
      [SCREEN_LAYOUT.id]: { view: 60, materials: 40 },
    },
  },
];

/** 布局记忆的 localStorage key（与库内部实现一致：无 panelIds 时就是 `<id>` 一段） */
export function layoutStorageKey(id: string): string {
  return `react-resizable-panels:${id}`;
}

/* ------------------------------------------------------- 当前布局快照（自定义布局用） */

/**
 * 每个分组**最近一次**的布局（拖动 / 程序化 setLayout 都会更新）。
 * 「窗口 → 保存布局」读它拿到当前各栏比例；不做持久化，重启后由各 Group 自己的记忆恢复。
 */
const liveLayouts = new Map<string, LayoutPanels>();

/** 从库给的 Layout（可能含 `"40%"` 这类字符串）里只挑出数字比例。 */
function toPanels(layout: Layout): LayoutPanels {
  const panels: Record<string, number> = {};
  for (const [panelId, value] of Object.entries(layout)) {
    if (typeof value === 'number') {
      panels[panelId] = value;
    }
  }
  return panels;
}

/** 由 `useLayoutGroup` 在 `onLayoutChanged` 时调用。 */
export function recordLiveLayout(id: string, layout: Layout): void {
  const panels = toPanels(layout);
  if (Object.keys(panels).length > 0) {
    liveLayouts.set(id, panels);
  }
}

/** 当前所有已挂载分组的比例快照（给「保存布局」用）。 */
export function snapshotLayouts(): Readonly<Record<string, LayoutPanels>> {
  return Object.fromEntries(liveLayouts);
}

/** 应用一份快照：逐个分组 setLayout（不在场上的分组会被跳过）。 */
export function applyLayoutSnapshot(snapshot: Readonly<Record<string, LayoutPanels>>): void {
  for (const [id, panels] of Object.entries(snapshot)) {
    applyLayoutPanels(id, panels);
  }
}

/** 取某组某个面板的默认比例（`Record` 在 noUncheckedIndexedAccess 下索引是 number|undefined） */
export function defaultPanelShare(spec: LayoutSpec, panelId: string): number {
  return spec.panels[panelId] ?? 0;
}

type LayoutApplier = (panels: LayoutPanels) => Layout | undefined;

/**
 * 已挂载的 Group：id → 命令式应用布局的函数。
 * 同一 id 出现两次（例如同一栏既开在主窗口又开在独立窗口）时后挂载的生效。
 */
const appliers = new Map<string, LayoutApplier>();

/** 由 useLayoutGroup 在挂载时登记；返回注销函数（给 useEffect 当清理用）。 */
export function registerLayoutGroup(id: string, apply: LayoutApplier): () => void {
  appliers.set(id, apply);
  return () => {
    if (appliers.get(id) === apply) {
      appliers.delete(id);
    }
  };
}

/** 记忆一次布局：用户拖过的比例下次启动还在。写失败（隐私模式/配额满）不影响界面。 */
export function rememberLayout(id: string, layout: Layout): void {
  try {
    localStorage.setItem(layoutStorageKey(id), JSON.stringify(layout));
  } catch {
    // 布局记忆是锦上添花，写不进去就算了
  }
}

/** 把一组比例应用到已挂载的 Group，并记住（预设走这条路，所以要落盘）。 */
export function applyLayoutPanels(id: string, panels: LayoutPanels): void {
  const applied = appliers.get(id)?.({ ...panels });
  // 只在真的算出了比例时才记忆：空布局写进 localStorage 会让下次启动读到 {}，
  // 而 setLayout 校验"key 数必须等于面板数"，那就成了启动即崩
  if (applied && Object.keys(applied).length > 0) {
    rememberLayout(id, applied);
  }
}

/** 应用一个预设：只改它列出的组，其余保持用户当前的样子。 */
export function applyLayoutPreset(preset: LayoutPreset): void {
  window.dispatchEvent(new CustomEvent('gamepilot:home-layout-preset', { detail: preset.id }));
  for (const [id, panels] of Object.entries(preset.groups)) {
    applyLayoutPanels(id, panels);
  }
}

/** 恢复默认布局（= 应用第一个预设，并把默认比例写回记忆）。 */
export function resetLayouts(): void {
  window.dispatchEvent(new Event('gamepilot:reset-home-layout'));
  const [fallback] = LAYOUT_PRESETS;
  if (fallback) {
    applyLayoutPreset(fallback);
  }
}
