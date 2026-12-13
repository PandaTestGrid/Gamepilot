/**
 * 策略树（policy.json）的数据模型：**嵌套 root 文档**，与引擎
 * `engine/src/gamepilot/policy.py` 的 v1 文档格式逐字段一致。
 *
 *   { version: 1, name?: string, meta?: {}, root: { id, type, params, children: [...] } }
 *
 * 节点字段：`id` / `type` / `label` / `params` / `children` / `claim`。
 * 引擎校验严格（未知字段直接报错），所以这里不引入 `extra` 之类的透传字段。
 */

export type PolicyNodeType =
  | 'root'
  | 'sequence'
  | 'selector'
  | 'random_selector'
  | 'parallel'
  | 'guard'
  | 'retry'
  | 'timeout'
  | 'cooldown'
  | 'delay'
  | 'until'
  | 'inverter'
  | 'compare'
  | 'skill';

export interface PolicyNode {
  readonly id: string;
  /** 类型字符串而不是窄联合：读到未知类型时原样显示，不吞数据（保存会被引擎拒绝） */
  readonly type: string;
  readonly label: string;
  /** 资源声明（`input.pointer` 等），交给仲裁层解释 */
  readonly claim: readonly string[];
  readonly params: Readonly<Record<string, unknown>>;
  /**
   * 同级执行顺序（默认 0，范围 -1000..1000）：数值大的先执行。
   * 引擎构建树时按它稳定排序；`guard` 的条件固定第一位，只排执行体。
   */
  readonly priority?: number;
  readonly children: readonly PolicyNode[];
}

export interface PolicyDoc {
  readonly version: number;
  readonly name: string;
  readonly meta: Readonly<Record<string, unknown>>;
  readonly root: PolicyNode | null;
}

export type PolicyNodeStatus = 'idle' | 'running' | 'success' | 'failed';

export type PolicyStatusMap = Readonly<Record<string, PolicyNodeStatus>>;

/** 单个节点的运行快照：引擎 `policy.run.status` 的 nodes 项 / 事件 extra 的字段。 */
export interface PolicyNodeRuntime {
  readonly status: PolicyNodeStatus;
  /** 本拍执行耗时（毫秒） */
  readonly ms: number;
  /** 含子树的累计耗时（毫秒） */
  readonly totalMs: number;
  readonly error: string | null;
}

export type PolicyRuntimeMap = Readonly<Record<string, PolicyNodeRuntime>>;

/**
 * 原始运行快照项：新版是对象 `{status, ms, totalMs, error}`，
 * 旧版引擎只返回字符串 status —— 两种都要能读。
 */
export type PolicyNodeSnapshot =
  | string
  | {
      readonly status?: unknown;
      readonly ms?: unknown;
      readonly totalMs?: unknown;
      readonly error?: unknown;
    };

export type PolicyNodeSnapshots = Readonly<Record<string, PolicyNodeSnapshot>>;
