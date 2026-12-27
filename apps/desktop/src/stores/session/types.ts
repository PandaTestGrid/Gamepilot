/**
 * 会话 store 的类型定义（只放类型，运行时零依赖）。
 *
 * 单独一个文件是为了让拆出去的 `session/*` 模块都能引用 store 的形状，
 * 又不会反过来 import `session.store.ts`（那会重新制造模块环）。
 */
import type { LoopProgress } from '@/lib/flow/flow-loop-progress';
import type { StreamPreview } from '@/lib/device/stream-policy';
import type { FramePayload, ProjectInfo } from '@/lib/rpc';
import type { RecordDraft } from '@/types';

export interface FrameState {
  readonly imageUrl: string;
  readonly index: number;
  readonly resolution: readonly [number, number];
  readonly node: string | null;
  readonly pending: string | null;
  readonly activeStepIds?: readonly string[];
  readonly tick: number;
  readonly fps: number;
  readonly captureMs: number;
  readonly detections: FramePayload['detections'];
  readonly ts: number;
}

export interface SessionState {
  readonly frames: Readonly<Record<string, FrameState>>;
  readonly running: Readonly<Record<string, boolean>>;
  /** 当前这次运行是从哪个步骤启动的（未传 stepId 或从头启动时记为 null，停止后清空） */
  readonly runningStartStep: Readonly<Record<string, string | null>>;
  /** 每台设备正在执行的工作流目录列表（每个 Tab 独立，切走之后也算还活着） */
  readonly runningWorkflowRoots: Readonly<Record<string, readonly string[]>>;
  /** 正在执行的循环：stepId → 当前次 / 总次数（节点头部「2 / 12」） */
  readonly loopProgress: Readonly<Record<string, Readonly<Record<string, LoopProgress>>>>;
  /** 断点暂停在哪一步（null = 没暂停）；由引擎的 `breakpoint_hit` 事件驱动 */
  readonly paused: Readonly<Record<string, string | null>>;
  /** 每台设备上的断点（步骤 id）。引擎是唯一真源，这里只是回显副本 */
  readonly breakpoints: Readonly<Record<string, readonly string[]>>;
  readonly ready: Readonly<Record<string, boolean>>;
  /** 投屏通道（Android scrcpy / iOS dvt / macOS quartz）与说明，底栏显示 */
  readonly links: Readonly<Record<string, { channel: string; note: string; capturePaused?: boolean }>>;
  /** 当前工作流（`project.get` 返回，RPC 名仍是 project） */
  readonly currentWorkflow: ProjectInfo | null;
  /** 正在切工作流 / 工作区：界面在「运行中」前转圈，避免热重载把停止态闪出来 */
  readonly switchingWorkflow: boolean;
  /** 正在切过去的目录（空串 = 没在切）；标签转圈钉在目标 Tab 上，不要留在旧的那张 */
  readonly switchingWorkflowRoot: string;
  /** 切入时已经在跑：交接期间继续画「运行中」（图重载后 running 会先变 false） */
  readonly holdRunningDuringSwitch: boolean;
  readonly connectingPhase: Readonly<Record<string, string>>;
  readonly error: string | null;
  readonly enterWorkflowSwitch: (root?: string) => void;
  readonly leaveWorkflowSwitch: () => void;
  readonly init: () => Promise<() => void>;
  /** 返回是否连接成功（组件据此决定是否收起设备弹层） */
  readonly connect: (deviceId: string, uri: string) => Promise<boolean>;
  readonly disconnect: (deviceId: string) => Promise<void>;
  readonly startRun: (deviceId: string, stepId?: string) => Promise<void>;
  readonly stopRun: (deviceId: string, workflowRoot?: string) => Promise<void>;
  /** 断点暂停后继续（`run.resume`） */
  readonly resumeRun: (deviceId: string) => Promise<void>;
  /** 单步：执行完当前这一步再停（`run.step`） */
  readonly stepRun: (deviceId: string) => Promise<void>;
  /** 给某个步骤设/清断点（`run.breakpoint`，参数名仍叫 edgeId，语义是步骤 id） */
  readonly setStepBreakpoint: (deviceId: string, stepId: string, enabled: boolean) => Promise<void>;
  readonly record: (deviceId: string, draft: RecordDraft) => Promise<void>;
  /** 不录模板直接建识别器（AI 识别器）；返回是否成功 */
  readonly createYoloRecognizer: (
    deviceId: string,
    label: string,
    spec: Readonly<Record<string, unknown>>,
  ) => Promise<boolean>;
  /** 更新已有 AI 识别器，可原子改名并级联引用。 */
  readonly updateYoloRecognizer: (
    deviceId: string,
    label: string,
    spec: Readonly<Record<string, unknown>>,
    newLabel?: string,
  ) => Promise<boolean>;
  /** 给 AI 识别器追加一个示例框；返回累计示例数（失败返回 null） */
  readonly addYoloExample: (
    deviceId: string,
    label: string,
    rect: readonly [number, number, number, number],
  ) => Promise<number | null>;
  readonly setThreshold: (deviceId: string, label: string, threshold: number) => Promise<void>;
  readonly setRecognizerEnabled: (deviceId: string, label: string, enabled: boolean) => Promise<boolean>;
  /** 切换模板搜索范围：region（只在录制区域找）/ full（整帧找，目标位置不固定时用） */
  readonly setRecognizerSearch: (deviceId: string, label: string, search: 'region' | 'full') => Promise<void>;
  /** 识别器改名：引擎级联改掉所有引用，返回改了几处（界面拿它做提示） */
  readonly renameRecognizer: (
    deviceId: string,
    label: string,
    to: string,
  ) => Promise<{ refs: { nodes: number; edges: number; scores: number } } | null>;
  /** 删除识别器/模板；被节点或边引用时引擎拒绝，原因进错误条 + 事件栏 */
  readonly removeRecognizer: (deviceId: string, label: string) => Promise<boolean>;
  readonly isReady: (deviceId: string) => boolean;
  /**
   * 扫描结果里引擎还在带的设备 → 对齐成"已连接"（界面重载/重启后不再显示"未连接"）。
   *
   * `onlyDeviceId`：独立窗口只认自己那一台 —— 否则每开一个画面窗口，
   * 都会把所有设备的推流帧率一起抬到 PREVIEW_FPS（主窗口那边刚按可见性压下去的 0fps 会被顶掉）。
   */
  readonly adoptLiveDevices: (onlyDeviceId?: string | null) => void;
  readonly clearError: () => void;
  /** 引擎重启时同时清掉拉帧定时器和推流策略缓存。 */
  readonly resetForEngineRestart: () => void;
  /** blob 渲染失败时改用 data URL（保证画面一定显示得出来） */
  readonly recoverImage: (deviceId: string) => Promise<void>;
  /**
   * 界面告诉引擎：这台设备我需要多少帧（0 = 停推）。
   *
   * pollFps 只影响**本窗口**拉帧的节奏：画面弹到独立窗口后，主窗口仍要让引擎
   * 继续推（独立窗口在看），但自己不必再 30fps 拉字节解码 —— 传 0 即可。
   */
  readonly setStreamPolicy: (
    deviceId: string,
    fps: number,
    pollFps?: number,
    preview?: StreamPreview,
  ) => void;
  /** 手动控制：轻触 / 滑动 / 功能键 */
  readonly tap: (deviceId: string, x: number, y: number) => Promise<void>;
  readonly swipe: (
    deviceId: string,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    durationMs: number,
  ) => Promise<void>;
  readonly pressKey: (deviceId: string, key: string) => Promise<void>;
  /** 实时触控事件（down/move/up）；move 是高频的，不等待响应 */
  readonly touch: (deviceId: string, phase: 'down' | 'move' | 'up', x: number, y: number) => Promise<boolean>;
  /** 刷新当前工作流信息（右栏「工作区」回显 + 中间画布） */
  /** 把一步操作录进当前工作流（返回新边 id，失败返回 null） */
  readonly recordStep: (deviceId: string, action: Record<string, unknown>) => Promise<string | null>;
  readonly refreshCurrentWorkflow: () => Promise<void>;
  /** 切换工作流目录：引擎热重载该目录的工作流（`project.set`） */
  readonly switchWorkflow: (dir: string) => Promise<void>;
  /**
   * 引擎已切好工作流（`workflow.*` 写操作后会切），界面回显 + 拉 graph，不重复 `project.set`。
   */
  readonly syncCurrentWorkflow: () => Promise<void>;
}

/** zustand `set` 在本组模块里的最小形状（避免每个模块各自 import store 类型）。 */
export type SessionSet = (
  partial:
    | Partial<SessionState>
    | ((state: SessionState) => Partial<SessionState> | SessionState),
) => void;
export type SessionGet = () => SessionState;
