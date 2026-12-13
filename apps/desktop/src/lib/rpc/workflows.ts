/**
 * 工作区（= 项目，同一个东西）› 工作流（契约：docs/WORKSPACE-CONTRACT.md **v4**）
 *
 * 层级只有两层（v4 §0）：
 *   工作区 = 用户选的一个文件夹（可以有多个，列表按最近使用排序）
 *   └── 工作流 = 一个目录 = `workflow.json` 清单（类型/默认值/识别器/变量）
 *       + 按类型的内容文件（流程 `graph.json`、行为树 `policy.json`、Jev `jev.json`）+ `templates/`
 *
 * 「项目」那一层已经取消：项目层的四个写方法（list/create/rename/delete）全部下线，
 * 只剩 `project.get` / `project.set`（当前工作流的读取/切换）。
 * 「脚本」也不当层级名，统一叫**工作流**（内部类型名 `Workflow*`）。
 */
import type { WorkflowType } from '@/lib/workflow/workflow-type';
import { rpc } from './transport';

/** 当前工作流：在哪、图里有什么（`project.get` / `project.set` 的返回，语义不变）。 */
export interface ProjectInfo {
  readonly root: string;
  /**
   * 工作流清单文件（新布局 = `<root>/workflow.json`；老布局迁移前可能仍指向 `graph.json`）。
   * 没有当前工作流时是空串。
   */
  readonly graphPath: string;
  readonly nodes: number;
  readonly edges: number;
  readonly recognizers: number;
  readonly templates: number;
  /**
   * 当前工作流类型（清单里的 `type`，引擎只读返回）。
   *
   * **主编辑区按它决定打开哪个编辑器**：切换工作区/工作流后，即使工作区列表还没刷新，
   * 也能按引擎的当前工作流拿到正确类型，不会把 Jev / 行为树按流程打开。
   * 老引擎没有这个字段 → `undefined`，界面退回列表里的类型。
   */
  readonly type?: WorkflowType | '';
}

/** 工作区列表里的一项：`name` = 用户起的名字（默认是目录名），`exists` = 目录还在不在。 */
export interface WorkspaceSummary {
  readonly name: string;
  readonly root: string;
  readonly active: boolean;
  readonly exists: boolean;
}

/** 工作流第一步的触发条件（调用节点用它显示“目标工作流什么时候触发”）。 */
export interface WorkflowTrigger {
  readonly type: string;
  readonly params: Readonly<Record<string, unknown>>;
}

/** 工作流摘要（树、面板、「跳到工作流」都用它）。 */
export interface WorkflowSummary {
  readonly name: string;
  readonly root: string;
  readonly nodes: number;
  readonly edges: number;
  readonly recognizers: number;
  readonly templates: number;
  /** 最新一次改动时间（epoch 秒，0 = 不知道）—— 面板里显示「10 分钟」用它 */
  readonly modified: number;
  /** 第一步的触发条件；老引擎没有这个字段，读不回来的图是 null。 */
  readonly trigger?: WorkflowTrigger | null;
  /** Enabled automatic trigger configuration, not live scheduler state. */
  readonly autoTrigger?: 'schedule' | 'interval';
  /** 工作流类型（行为树 / Jev / 流程）；老引擎没有这个字段 → 收窄时按 `'flow'` 兜底。 */
  readonly type?: WorkflowType;
  /**
   * 这份工作流的清单/内容文件读不回来时的原因（有值 = 计数都是 0）。
   * 引擎不会因为一份坏图就不给列表了，界面要把它标出来，别静默当空图。
   */
  readonly error?: string;
}

/** 整棵树：工作区根（标题行显示它的 basename）+ 这个工作区里的所有工作流。 */
export interface WorkspaceTreePayload {
  readonly root: string;
  readonly workflows: readonly WorkflowSummary[];
}

/** 工作流写操作（workflow.*）的统一返回：刷新后的工作流列表 + 当前工作流 root。 */
export interface WorkflowLibrary {
  readonly items: WorkflowSummary[];
  readonly current: string;
}

export function projectGet(): Promise<ProjectInfo> {
  return rpc<ProjectInfo>('project.get', {});
}

export function projectSet(dir: string, create = false): Promise<ProjectInfo> {
  return rpc<ProjectInfo>('project.set', { dir, create });
}

/* ---------------------- 工作区层：workspace.* ---------------------- */

/** `workspace.list`：当前工作区 + 最近使用过的列表 + 系统推荐目录。 */
export interface WorkspaceListResult {
  /** 当前工作区 root；`null` = 还没选过任何一个 */
  readonly active: string | null;
  /** 系统推荐目录（面板底部「默认工作区」用它） */
  readonly recommended: string;
  readonly items: readonly WorkspaceSummary[];
}

/**
 * 整棵树：工作区根（标题行显示它的 basename）+ 这个工作区里的所有工作流。
 * 带 `root` = 读那个工作区（只读，不改当前工作区/工作流）——侧栏同时展开多个工作区时用。
 */
export function workspaceTree(root?: string): Promise<WorkspaceTreePayload> {
  return rpc<WorkspaceTreePayload>('workspace.tree', root ? { root } : {});
}

/** 最近用过的工作区列表（面板那个浮层用它；树用 `workspace.tree`）。 */
export function workspaceList(): Promise<WorkspaceListResult> {
  return rpc<WorkspaceListResult>('workspace.list', {});
}

/** 工作区写操作（add/remove）的统一返回：列表 + 当前工作区的整棵树 + 当前工作流 root。 */
export interface WorkspaceMutation {
  readonly items: readonly WorkspaceSummary[];
  readonly tree: WorkspaceTreePayload;
  readonly current: string;
}

export interface WorkspaceAdded extends WorkspaceMutation {
  readonly root: string;
  /** 登记后列表里显示的名字（用户输的，或退回的目录名） */
  readonly name: string;
}

export interface WorkspaceRemoved extends WorkspaceMutation {
  /** 移掉的是当前工作区时这里是新的当前工作区；列表空了就是 null */
  readonly active: string | null;
  /** 真删的情况下 = 被删掉的目录路径（`deleteFiles:false` 时为空串） */
  readonly removed: string;
}

/**
 * 登记一个工作区并切过去。
 *
 * - `name`：用户输的名字（界面第二步输的，默认预填目录名）；省略/空白 → 引擎退回 `basename(dir)`。
 * - `create` 默认 true（目录不存在就建）；false 且不存在 → 引擎报「工作区目录不存在」。
 * - 同一个 `dir` 再加一次是**幂等**的：提到最前、设为当前，**名字更新成这次传的**。
 * - **不建任何目录内容**（v4 §2.1：空文件夹保持空着，连一个默认子目录都不建）。
 */
export function workspaceAdd(dir: string, name?: string, create = true): Promise<WorkspaceAdded> {
  return rpc<WorkspaceAdded>('workspace.add', {
    dir,
    ...(name && name.trim() ? { name: name.trim() } : {}),
    create,
  });
}

/**
 * 移除一个工作区。
 *
 * `deleteFiles: true`（默认）= 把整个目录**真删除**（`shutil.rmtree`，不可恢复，
 * 所以界面必须先二次确认）；`deleteFiles: false` = 只从列表移除，磁盘一个字节不动。
 */
export function workspaceRemove(dir: string, deleteFiles: boolean): Promise<WorkspaceRemoved> {
  return rpc<WorkspaceRemoved>('workspace.remove', { dir, deleteFiles });
}

/* ---------------------- 工作流层：workflow.* ---------------------- */

/**
 * 新建工作流并切过去（`name` 必填：界面弹输入框让你起名，引擎不会替你起）。
 * 建在**当前工作区根**下；没有当前工作区 → 引擎报「请先选择工作区」。
 *
 * `type` 省略 = 引擎默认 `'flow'`（流程）；老引擎不认这个参数时也不会被多发的字段绊倒，
 * 所以显式选了类型才发。
 */
export function workflowCreate(
  name: string,
  type?: WorkflowType,
): Promise<WorkflowLibrary & { created: string }> {
  return rpc<WorkflowLibrary & { created: string }>('workflow.create', {
    name,
    ...(type ? { type } : {}),
  });
}

export function workflowRename(dir: string, name: string): Promise<WorkflowLibrary & { root: string }> {
  return rpc<WorkflowLibrary & { root: string }>('workflow.rename', { dir, name });
}

/** 复制一个已有工作流（整个目录：清单 + 内容文件 + templates/）到新名字并切过去；`name` 省略 = 引擎自动「<原名>-副本」。 */
export function workflowDuplicate(
  dir: string,
  name?: string,
): Promise<WorkflowLibrary & { created: string }> {
  return rpc<WorkflowLibrary & { created: string }>('workflow.duplicate', {
    dir,
    ...(name && name.trim() ? { name: name.trim() } : {}),
  });
}

/** **真删除**一个工作流目录（不可恢复：界面必须先二次确认）。 */
export function workflowDelete(dir: string): Promise<WorkflowLibrary & { removed: string }> {
  return rpc<WorkflowLibrary & { removed: string }>('workflow.delete', { dir });
}

/**
 * 把**整个工作流目录**打包成 zip（workflow.json + 内容文件 + `templates/` + 训练标注；
 * 跳过 `.runs` 执行证据），写到用户选好的绝对路径。
 *
 * 为什么不给前端 graph JSON：模板图、标注都在目录里，只发图会丢模板。
 */
export interface WorkflowExportResult {
  /** 实际写出的 zip 路径（没有 .zip 后缀时引擎会补上） */
  readonly target: string;
  /** 打包进去的文件数 */
  readonly files: number;
  /** zip 文件字节数 */
  readonly bytes: number;
}

export function workflowExport(dir: string, target: string): Promise<WorkflowExportResult> {
  return rpc<WorkflowExportResult>('workflow.export', { dir, target });
}

/**
 * 从一个工作流 zip 导入成**当前工作区里的新工作流**（成功后切过去）。
 *
 * `name` 省略时用 zip 文件名；重名由引擎自动加「-导入」后缀，不覆盖已有工作流。
 */
export function workflowImport(
  path: string,
  name?: string,
): Promise<WorkflowLibrary & { created: string }> {
  return rpc<WorkflowLibrary & { created: string }>('workflow.import', {
    path,
    ...(name && name.trim() ? { name: name.trim() } : {}),
  });
}
