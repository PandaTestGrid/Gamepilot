/**
 * ui store 的完整状态形状（只在 store 组装与各 slice 工厂里用）。
 */
import type { DeviceTabId } from '@/lib/device/device-kinds';
import type { DockTab, RecordDraft, RecordMode, RightTab } from '@/types';

import type {
  GridColumns,
  GridPreviewPreset,
  MaterialFilter,
  NodeScale,
  ScreenLayout,
  SwipeRecordMode,
  WorkflowHistoryEntry,
} from './prefs';

/**
 * 中间编辑器区打开的一份 AI 识别文档。
 *
 * `root` = 它属于哪个工作流：识别器是写在某个工作流的清单（workflow.json）里的，
 * 所以「二分测试里新建」和「战斗里新建」是**两份不同的文档**，不能共用一个编辑框，
 * 否则两边的样本会混进同一份类别列表。
 */
export interface AiEditorTarget {
  readonly deviceId: string;
  readonly label: string | null;
  readonly root: string;
}

/** 策略节点录制目标：回填到哪个节点的哪个识别器槽位。 */
export interface PolicyRecTarget {
  readonly nodeId: string;
  readonly slot: number;
}

/** 策略节点录制成果：识别器 label + 它的节点/槽位归属。 */
export interface PolicyRecResult extends PolicyRecTarget {
  readonly label: string;
}

export interface UiState {
  readonly recordMode: RecordMode;
  /**
   * 这一轮框选要产出的识别器种类：普通框选/点选是 `template`（图像匹配）；
   * 从「文字识别」入口进来是 `ocr` —— 框出来的草稿会换成 OCR 表单（`OcrRecognizerDialog`）。
   * 两种识别器的交互（拖框、四角缩放、Esc 取消）完全一样，只有表单字段不同。
   */
  readonly recordKind: 'template' | 'ocr';
  readonly draft: RecordDraft | null;
  readonly devicePopoverOpen: boolean;
  /** 设备弹层选中的分类（上次选哪类，下次打开还在那类） */
  readonly deviceTab: DeviceTabId;
  readonly rightTab: RightTab;
  /** 底部调试抽屉：当前 Tab + 是否展开（点同一个 Tab = 收起） */
  readonly dockTab: DockTab;
  readonly dockOpen: boolean;
  readonly sequence: number;
  /**
   * 点选录制时的正方形边长（**设备像素**，默认 120，范围 32~320）。
   * 归一化 w/h 由草稿里的 `resolution` 换算：w = px / 宽，h = px / 高 ——
   * 这样在竖屏上也是真正的像素正方形，而不是归一化正方形（会变成细长条）。
   */
  readonly pickSize: number;
  readonly setPickSize: (size: number) => void;
  readonly setRecordMode: (mode: RecordMode) => void;
  readonly toggleRecording: () => void;
  /** 控制模式：开启后画面栏的鼠标操作会直接作用于设备（scrcpy 那样） */
  readonly controlMode: boolean;
  readonly toggleControl: () => void;
  /** 录操作：把画面上的每次点击/滑动录成工作流里的一步 */
  readonly recordActionMode: boolean;
  readonly toggleRecordAction: () => void;
  /**
   * 关掉框选 / 点选 / 录操作（以及未确认草稿、模块上的点选/框选/滑动录制）。
   * 点到画面和工具栏以外、或按 Esc 时走这里。
   */
  readonly cancelCaptureTools: () => void;
  /** 画面栏「素材区」列表的筛选：全部（默认）/ 只看命中的 */
  readonly materialFilter: MaterialFilter;
  readonly setMaterialFilter: (filter: MaterialFilter) => void;
  /** 画布节点卡片尺寸（小/中/大） */
  readonly nodeScale: NodeScale;
  readonly setNodeScale: (scale: NodeScale) => void;
  /** 多开网格列数：auto = 按可用宽度算，1/2/3 = 手动钉死 */
  readonly gridColumns: GridColumns;
  readonly setGridColumns: (columns: GridColumns) => void;
  /** 多开网格的预览清晰度（只影响推给界面的预览 JPEG，不影响识别） */
  readonly gridPreview: GridPreviewPreset;
  readonly setGridPreview: (preview: GridPreviewPreset) => void;
  /** 多设备画面布局：宫格 / 演讲者 / 顶部缩略图 / 侧边缩略图 */
  readonly screenLayout: ScreenLayout;
  readonly setScreenLayout: (layout: ScreenLayout) => void;
  /** 画面栏下半格（素材区）是否展开：收起时只留一行标题，画面拿走全部高度 */
  readonly materialOpen: boolean;
  /**
   * 中间栏打开过的工作流（IDE 式标签，绝对路径，按打开顺序）。
   * 引擎同一时刻只加载一个工作流（`switchWorkflow`）；关标签不删文件。
   */
  readonly openWorkflowTabs: readonly string[];
  readonly pruneOpenWorkflowTabs: (keepRoots: readonly string[]) => void;
  /** 工作区/工作流都没了时清空标签（含 localStorage），避免只剩历史 Tab。 */
  readonly clearOpenWorkflowTabs: () => void;
  /**
   * 中间栏显示开始页（最近 / 历史）。
   *
   * 冷启动先给开始页，用户点「最近 / 历史」里的一条再进图；
   * 不往面板头加额外按钮 —— 打开任何工作流就收起，标签全关时再出现。
   */
  readonly startPageOpen: boolean;
  readonly hideStartPage: () => void;
  /** 打开过的工作流（跨标签/重启保留；中间开始页的「历史」用它）。 */
  readonly workflowHistory: readonly WorkflowHistoryEntry[];
  readonly clearWorkflowHistory: () => void;
  readonly renameOpenWorkflowTab: (fromRoot: string, toRoot: string) => void;
  readonly openWorkflowTab: (root: string) => void;
  readonly closeWorkflowTab: (root: string) => void;
  /** 拖动标签调整顺序（把 fromRoot 移到 toRoot 的位置） */
  readonly reorderWorkflowTabs: (fromRoot: string, toRoot: string) => void;
  /** 左右并排两个打开的工作流（副栏为快照，引擎仍只加载当前目录） */
  readonly workflowSplitOpen: boolean;
  readonly toggleWorkflowSplit: () => void;
  /** 工作流画布「重新布局」：清 localStorage 摆位并让 FlowCanvas 回到默认网格 */
  readonly flowRelayoutGeneration: number;
  readonly relayoutFlowCanvas: () => void;
  /** 面板尺寸跟着它走（`Panel` 的 collapse/expand，见 ScreenPane） */
  readonly setMaterialOpen: (open: boolean) => void;
  /** 左侧栏（画面栏）、中间栏（工作流）、工作流下方控制台/配置抽屉、右侧栏（工作区/识别器）的展开/收起状态 */
  readonly leftPaneOpen: boolean;
  readonly editorPaneOpen: boolean;
  readonly flowDockOpen: boolean;
  readonly flowDockTab: 'config' | 'console';
  readonly rightPaneOpen: boolean;
  /** 右侧 AI 会话面板 / 设置弹窗 */
  readonly chatOpen: boolean;
  readonly settingsOpen: boolean;
  /** 设置弹窗当前分类（打开时可指定，例如从 Jev 面板直接落到「Jev 模型」） */
  readonly settingsTab: string;
  readonly openSettings: (tab?: string) => void;
  readonly setSettingsTab: (tab: string) => void;
  /** 画布右侧弹出的「工作流全局配置」抽屉 */
  readonly flowGlobalSettingsOpen: boolean;
  readonly setLeftPaneOpen: (open: boolean) => void;
  readonly setEditorPaneOpen: (open: boolean) => void;
  readonly setFlowDockOpen: (open: boolean) => void;
  readonly setFlowDockTab: (tab: 'config' | 'console') => void;
  readonly openFlowConfig: () => void;
  readonly setRightPaneOpen: (open: boolean) => void;
  readonly setFlowGlobalSettingsOpen: (open: boolean) => void;
  readonly toggleFlowGlobalSettings: () => void;
  readonly toggleLeftPane: () => void;
  readonly toggleEditorPane: () => void;
  readonly toggleFlowDock: () => void;
  readonly toggleRightPane: () => void;
  readonly toggleChat: () => void;
  readonly toggleSettings: () => void;
  /** 录制完成后把新识别器写入该 flow 步骤的 `params.rec`（或条件模块的指定条件槽位） */
  readonly pendingFlowRecStepId: string | null;
  readonly pendingFlowRecSlot: { readonly groupIndex: number; readonly rowIndex: number } | null;
  readonly beginRecordRecognizerForFlowStep: (
    stepId: string,
    slot?: { readonly groupIndex: number; readonly rowIndex: number },
  ) => void;
  /**
   * 新建「文字识别」识别器：进入框选态，并让接下来的草稿使用 OCR 表单。
   *
   * 传 `stepId`/`slot` 时，保存后识别器自动填进该步骤的条件槽位 ——
   * 与「录制模板」走同一套 `pendingFlowRec*`，只是录的是 `record.ocr`。
   */
  readonly beginOcrRecognizerCapture: (options?: {
    readonly stepId?: string;
    readonly slot?: { readonly groupIndex: number; readonly rowIndex: number };
  }) => void;
  readonly clearPendingFlowRecStep: () => void;
  /**
   * 策略节点内「录制」：录完把识别器回填到该策略节点的指定槽位（不写工作流步骤）。
   * 与 `pendingFlowRecStepId` 互斥，同一轮框选只有一个回填目标。
   */
  readonly pendingPolicyRec: PolicyRecTarget | null;
  readonly beginRecordRecognizerForPolicy: (nodeId: string, slot: number) => void;
  readonly clearPendingPolicyRec: () => void;
  /** 策略节点录制成果：录制成功时由 session 写入，策略面板消费后清空。 */
  readonly policyRecResult: PolicyRecResult | null;
  /** 读取并清空 `policyRecResult`（消费即清，避免同一结果回填两次）。 */
  readonly consumePolicyRecResult: () => PolicyRecResult | null;
  /** 在画面栏框选点击随机范围（写入 flow 步骤的 rect） */
  readonly pendingFlowClickRegionStepId: string | null;
  readonly beginPickClickRegionForFlowStep: (stepId: string) => void;
  readonly clearPendingFlowClickRegionStep: () => void;
  /** 在画面栏点选点击坐标（写入 flow 步骤的 x/y） */
  readonly pendingFlowClickCoordStepId: string | null;
  readonly beginPickClickCoordForFlowStep: (stepId: string) => void;
  readonly clearPendingFlowClickCoordStep: () => void;
  /** 在画面栏拖出滑动轨迹（写入 flow 滑动步骤的起止坐标与时长） */
  readonly pendingFlowSwipeStepId: string | null;
  /**
   * 滑动录制方式：
   * - `single`：只管起止点 + 时长（直线，最常用，内容文件不会变长）
   * - `track`：额外记轨迹（连续滑动）与末端按住（推摇杆）
   */
  readonly pendingFlowSwipeMode: SwipeRecordMode;
  readonly beginRecordSwipeForFlowStep: (stepId: string, mode?: SwipeRecordMode) => void;
  readonly clearPendingFlowSwipeStep: () => void;
  readonly toggleDevicePopover: (open?: boolean) => void;
  readonly setDeviceTab: (tab: DeviceTabId) => void;
  readonly setRightTab: (tab: RightTab) => void;
  /** 中间编辑器区打开的 AI 识别器文档：null = 没打开（标签条里没有它） */
  readonly aiEditor: AiEditorTarget | null;
  /**
   * 开着的全部 AI 识别文档（标签条顺序）。新建和编辑可以同时开着，互不覆盖。
   */
  readonly aiEditorTabs: readonly AiEditorTarget[];
  /**
   * 中间栏标签条里，AI 识别文档是不是当前选中的那份。
   *
   * 文档开着但选中工作流时（`false`），它只退到后台、**不卸载**：
   * 未保存的框/样本/录制现场都保留，点它的标签就能原样回来。
   */
  readonly aiEditorActive: boolean;
  /** 打开（或切到）一份 AI 识别文档：同一份不会重复开标签。 */
  readonly openAiEditor: (deviceId: string, label: string | null, root: string) => void;
  /** 点 AI 识别标签：把这份文档切到前面（不传 = 当前那份）。 */
  readonly activateAiEditor: (target?: AiEditorTarget) => void;
  /** 点工作流标签：切回画布，AI 识别文档留在标签条里继续开着。 */
  readonly activateWorkflowDocument: () => void;
  /** 关一份 AI 识别文档（不传 = 当前那份）；还有别的就接着显示前一份。 */
  readonly closeAiEditor: (target?: AiEditorTarget) => void;
  readonly toggleDock: (tab: DockTab) => void;
  readonly closeDock: () => void;
  readonly beginDraft: (input: {
    rect: readonly [number, number, number, number];
    score: number;
    mode?: 'marquee' | 'pick';
    pickCenter?: readonly [number, number];
    /** 点选草稿的设备像素分辨率（用来在改大小时保持像素正方形） */
    resolution?: readonly [number, number];
    label?: string;
    /**
     * 覆盖这枚草稿的识别器种类（默认取 `recordKind`）。
     * 画面栏 OCR 扫描后点文字框走这里：直接开 OCR 表单并带上读到的字。
     */
    kind?: 'template' | 'ocr';
    /** kind=ocr 的初始「要识别的文字」 */
    text?: string;
  }) => void;
  readonly updateDraft: (patch: Partial<RecordDraft>) => void;
  readonly cancelDraft: () => void;
  /** 确认草稿：一次交互内同时落 识别器 + 节点 + 边，并写事件（可撤销的原子操作） */
  readonly commitDraft: () => void;
}

/** zustand set/get 在本组模块里的最小形状。 */
export type UISet = (partial: Partial<UiState> | ((state: UiState) => Partial<UiState> | UiState)) => void;
export type UIGet = () => UiState;
