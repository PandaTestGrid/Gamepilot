/**
 * 策略树节点目录：类型、分组、默认参数与 id 生成。
 *
 * 类型集与引擎 `core/policy_model.py` 的 `POLICY_TYPES` 一一对应（13 种）。
 * 默认参数用**运行时认的词表**（`items` / `seconds` / `retries` / `cooldown` /
 * `max_iterations` / `action`），避免"能保存、跑起来参数被忽略"。
 */
import type { PolicyDoc, PolicyNode, PolicyNodeType } from './types';

export interface PolicyTypeMeta {
  readonly type: PolicyNodeType;
  readonly kind: 'root' | 'composite' | 'decorator' | 'leaf';
  readonly label: string;
  readonly defaultLabel: string;
  readonly hint: string;
  readonly defaultParams: Readonly<Record<string, unknown>>;
}

/** 子节点数量规则：组合节点有下限（守卫要条件 + 至少 1 步），修饰节点恰好 1 个。 */
export interface PolicyChildBounds {
  readonly min: number;
  readonly max: number;
}

const TYPES: readonly PolicyTypeMeta[] = [
  {
    type: 'root',
    kind: 'root',
    label: '根',
    defaultLabel: '根节点',
    hint: '文档入口（透明节点）：只挂 1 个顶层逻辑节点',
    defaultParams: {},
  },
  {
    type: 'sequence',
    kind: 'composite',
    label: '顺序',
    defaultLabel: '按顺序执行',
    hint: '依次执行子节点，失败即失败',
    defaultParams: {},
  },
  {
    type: 'selector',
    kind: 'composite',
    label: '选择',
    defaultLabel: '优先选择',
    hint: '每拍重评估，执行第一个可执行的分支',
    defaultParams: {},
  },
  {
    type: 'random_selector',
    kind: 'composite',
    label: '随机选择',
    defaultLabel: '随机选择分支',
    hint: '每拍随机顺序选一个可执行分支',
    defaultParams: {},
  },
  {
    type: 'parallel',
    kind: 'composite',
    label: '并行',
    defaultLabel: '同时执行',
    hint: '子节点同时 tick',
    defaultParams: { mode: 'all' },
  },
  {
    type: 'guard',
    kind: 'composite',
    label: '守卫',
    defaultLabel: '条件守卫',
    hint: '第 1 个子节点是条件，其余按顺序执行（至少 2 个）',
    defaultParams: {},
  },
  {
    type: 'retry',
    kind: 'decorator',
    label: '重试',
    defaultLabel: '失败后重试',
    hint: '失败后重试（恰好 1 个子节点）',
    defaultParams: { retries: 2, cooldown: 0 },
  },
  {
    type: 'timeout',
    kind: 'decorator',
    label: '超时',
    defaultLabel: '限时执行',
    hint: '超过时限判失败（恰好 1 个子节点）',
    defaultParams: { seconds: 2 },
  },
  {
    type: 'cooldown',
    kind: 'decorator',
    label: '冷却',
    defaultLabel: '冷却后执行',
    hint: '子节点结束后冷却再进入（恰好 1 个子节点）',
    defaultParams: { seconds: 1 },
  },
  {
    type: 'delay',
    kind: 'decorator',
    label: '延迟',
    defaultLabel: '延迟进入',
    hint: '延迟进入子树（恰好 1 个子节点）',
    defaultParams: { seconds: 1 },
  },
  {
    type: 'until',
    kind: 'decorator',
    label: '重复直到',
    defaultLabel: '直到成功',
    hint: '重复执行子节点直到成功（恰好 1 个子节点）',
    defaultParams: { max_iterations: 0 },
  },
  {
    type: 'inverter',
    kind: 'decorator',
    label: '取反',
    defaultLabel: '结果取反',
    hint: '取反子节点的成功/失败（恰好 1 个子节点）',
    defaultParams: {},
  },
  {
    type: 'compare',
    kind: 'leaf',
    label: '识别条件',
    defaultLabel: '识别条件',
    hint: '识别器图片出现/消失（可多图 且/或）',
    // 空槽位：界面显示"选识别器"，保存前会被拦下（与工作流的条件模块同口径）
    defaultParams: { items: [{ key: '' }], mode: 'all' },
  },
  {
    type: 'skill',
    kind: 'leaf',
    label: '动作',
    defaultLabel: '执行动作',
    hint: '点击识别器/坐标、按键、文字、滑动、延时',
    defaultParams: { action: { type: 'click', x: 0.5, y: 0.5 } },
  },
];

const GROUPS: ReadonlyArray<{ readonly label: string; readonly types: readonly PolicyNodeType[] }> = [
  {
    label: '控制节点',
    types: ['sequence', 'selector', 'random_selector', 'parallel', 'guard'],
  },
  { label: '修饰节点', types: ['retry', 'timeout', 'cooldown', 'delay', 'until', 'inverter'] },
  { label: '叶子节点', types: ['compare', 'skill'] },
];

const BY_TYPE = new Map(TYPES.map((meta) => [meta.type, meta]));

export const POLICY_TYPE_LIST = TYPES;

/** 按类型分组（面板左栏的顺序就是这里的顺序）。 */
export const POLICY_NODE_GROUPS: ReadonlyArray<{
  readonly label: string;
  readonly items: readonly PolicyTypeMeta[];
}> = GROUPS.map((group) => ({
  label: group.label,
  items: group.types.flatMap((type) => {
    const meta = BY_TYPE.get(type);
    return meta ? [meta] : [];
  }),
}));

export const POLICY_STATUS_LABELS: Readonly<Record<string, string>> = {
  idle: '空闲',
  running: '运行中',
  success: '成功',
  failed: '失败',
};

export function policyTypeMeta(type: string): PolicyTypeMeta {
  const known = BY_TYPE.get(type as PolicyNodeType);
  if (known) {
    return known;
  }
  // 未知类型原样保留：读到的文件里若真有，界面显示类型名而不是当成别的类型
  return {
    type: type as PolicyNodeType,
    kind: 'leaf',
    label: type,
    defaultLabel: type,
    hint: '',
    defaultParams: {},
  };
}

export function policyTypeLabel(type: string): string {
  return policyTypeMeta(type).label;
}

export function policyNodeDisplayLabel(node: Pick<PolicyNode, 'label' | 'type'>): string {
  return node.label.trim() || policyTypeMeta(node.type).defaultLabel;
}

/** 该类型的子节点数量规则（未知类型按叶子处理）。 */
export function policyChildBounds(type: string): PolicyChildBounds {
  const meta = policyTypeMeta(type);
  if (meta.kind === 'composite') {
    // 守卫 = 条件 + 至少 1 步；其余组合节点至少 1 个子节点
    return { min: type === 'guard' ? 2 : 1, max: Number.POSITIVE_INFINITY };
  }
  if (meta.kind === 'decorator') {
    return { min: 1, max: 1 };
  }
  if (meta.kind === 'root') {
    return { min: 1, max: 1 };
  }
  return { min: 0, max: 0 };
}

/** 该节点现在能不能再挂一个子节点（组合：随时；修饰：还没子节点时；叶子：不能）。 */
export function canAcceptChild(type: string, childCount: number): boolean {
  const bounds = policyChildBounds(type);
  return childCount < bounds.max;
}

export function emptyPolicyDoc(): PolicyDoc {
  return { version: 1, name: '', meta: {}, root: null };
}

/** 默认根节点的固定 id：空策略一打开就有一棵树（和流程的启动器一样），不再先看到空画布。 */
export const DEFAULT_POLICY_ROOT_ID = 'p_root';
/** 默认根节点下那个顶层选择器的固定 id（旧文档迁移时也用它）。 */
export const DEFAULT_POLICY_SELECTOR_ID = 'p_root_fallback';

/** 空策略的默认树：Root（入口）→ 空选择器（顶层逻辑），叶子由用户挂上来。 */
export function createDefaultPolicyRoot(): PolicyNode {
  return {
    id: DEFAULT_POLICY_ROOT_ID,
    type: 'root',
    label: '根',
    claim: [],
    params: {},
    children: [
      {
        id: DEFAULT_POLICY_SELECTOR_ID,
        type: 'selector',
        label: '优先选择',
        claim: [],
        params: {},
        children: [],
      },
    ],
  };
}

/** 空策略文档 = 带默认根节点（根还不能保存，等用户补了子节点才会自动落盘）。 */
export function defaultPolicyDoc(): PolicyDoc {
  return { ...emptyPolicyDoc(), root: createDefaultPolicyRoot() };
}

/** 原样的默认树（Root → 空选择器）：开始页提示与模板入口据此保留。 */
export function isPristinePolicyRoot(node: PolicyNode | null | undefined): boolean {
  if (!node || node.type !== 'root' || node.children.length !== 1) {
    return false;
  }
  const top = node.children[0];
  return top !== undefined && top.type === 'selector' && top.children.length === 0;
}

/** 参数深拷贝（默认参数/复制子树共用；参数只含 JSON 值）。 */
export function clonePolicyParams(params: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return JSON.parse(JSON.stringify(params)) as Record<string, unknown>;
}

let sequence = 0;

/** `p_` 前缀与步骤链的 `s_` 隔离；字符集满足引擎 id 规则 `[A-Za-z0-9_.:-]`。 */
export function newPolicyNodeId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) {
    return `p_${uuid.replaceAll('-', '').slice(0, 12)}`;
  }
  sequence = (sequence + 1) % 1_000_000;
  return `p_${Date.now().toString(36)}_${sequence.toString(36)}`;
}

export function createPolicyNode(type: string): PolicyNode {
  const meta = policyTypeMeta(type);
  return {
    id: newPolicyNodeId(),
    type,
    label: meta.defaultLabel,
    claim: [],
    params: clonePolicyParams(meta.defaultParams),
    children: [],
  };
}

export type PolicyTemplate = 'combat' | 'sequence';

/** 可直接保存的起步树，避免用户从空画布猜组合节点和父子关系。 */
export function createPolicyTemplate(template: PolicyTemplate): PolicyDoc {
  if (template === 'sequence') {
    return {
      version: 1,
      name: '顺序流程',
      meta: {},
      root: {
        id: DEFAULT_POLICY_ROOT_ID,
        type: 'root',
        label: '根',
        claim: [],
        params: {},
        children: [{
          id: 'p_sequence_root',
        type: 'sequence',
        label: '顺序执行',
        claim: [],
        params: {},
        children: [
          {
            id: 'p_wait_ready',
            type: 'compare',
            label: '等待就绪',
            claim: [],
            params: { items: [{ key: 'detections.已就绪' }], mode: 'all' },
            children: [],
          },
          {
            id: 'p_action',
            type: 'skill',
            label: '执行动作',
            claim: [],
            params: { action: { type: 'click', x: 0.5, y: 0.5 } },
            children: [],
          },
        ],
        }],
      },
    };
  }
  return {
    version: 1,
    name: '实时战斗',
    meta: {},
    root: {
      id: DEFAULT_POLICY_ROOT_ID,
      type: 'root',
      label: '根',
      claim: [],
      params: {},
      children: [{
      id: 'p_combat_root',
      type: 'selector',
      label: '优先处理危险',
      claim: [],
      params: {},
      children: [
        {
          id: 'p_dodge_when_low',
          type: 'sequence',
          label: '低血量闪避',
          claim: [],
          params: {},
          children: [
            {
              id: 'p_hp_low',
              type: 'compare',
              label: '识别到危险提示',
              claim: [],
              params: { items: [{ key: 'detections.危险提示' }], mode: 'all' },
              children: [],
            },
            {
              id: 'p_dodge',
              type: 'skill',
              label: '闪避',
              claim: ['input.pointer'],
              params: { action: { type: 'click', target: '闪避按钮' } },
              children: [],
            },
          ],
        },
        {
          id: 'p_attack',
          type: 'skill',
          label: '攻击',
          claim: ['input.attack'],
          params: { action: { type: 'click', target: '攻击按钮' } },
          children: [],
        },
      ],
    }],
    },
  };
}
