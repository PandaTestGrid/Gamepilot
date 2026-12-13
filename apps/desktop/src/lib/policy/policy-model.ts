/**
 * 策略树编辑模型（纯函数）：解析 / 序列化 / 增删改 / 校验 / 扁平化。
 *
 * 文档形状与引擎 `engine/src/gamepilot/policy.py` 一致（嵌套 `root`）。
 * 校验镜像存储层规则（类型集、children 结构、id 规则、上限），保存前先跑一遍；
 * 真正的落盘仍由引擎 `policy.save` 再校验一次。
 */
import {
  canAcceptChild,
  createPolicyNode,
  POLICY_TYPE_LIST,
  policyChildBounds,
  policyNodeDisplayLabel,
  policyTypeLabel,
  policyTypeMeta,
} from './policy-meta';
import type { PolicyDoc, PolicyNode } from './types';

export interface PolicyNodePatch {
  readonly type?: string;
  readonly label?: string;
  readonly params?: Readonly<Record<string, unknown>>;
  /** 同级排序优先级（0 = 不参与，按文档顺序）；范围 -1000..1000 */
  readonly priority?: number;
}

export interface PolicyAddResult {
  readonly doc: PolicyDoc;
  readonly nodeId: string | null;
  /** 加不了时的原因（面板直接显示，不弹窗） */
  readonly error: string | null;
}

export interface PolicyTreeRow {
  readonly node: PolicyNode;
  readonly depth: number;
}

/** 引擎 id 规则：1..64 位字母/数字/_/./:/- */
const ID_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/;
const MAX_DEPTH = 64;
const MAX_NODES = 2000;
const MAX_LABEL = 200;
const MAX_NAME = 120;
const KNOWN_TYPES = new Set<string>(POLICY_TYPE_LIST.map((item) => item.type));

/** 优先级范围（与引擎 `policy.py` 一致）；默认 0 = 按文档顺序 */
export const POLICY_PRIORITY_MIN = -1000;
export const POLICY_PRIORITY_MAX = 1000;

/** 子节点全部参与 priority 排序的组合节点；guard 只排执行体（条件固定第一） */
const PRIORITY_ORDERED_TYPES = new Set<string>(['sequence', 'selector', 'random_selector']);

export function clampPolicyPriority(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(POLICY_PRIORITY_MAX, Math.max(POLICY_PRIORITY_MIN, Math.trunc(value)));
}

function priorityOf(node: PolicyNode): number {
  return node.priority ?? 0;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** 解析一个节点（递归）；缺 id/type 时返回 null。 */
export function parsePolicyNode(raw: unknown): PolicyNode | null {
  const data = asRecord(raw);
  if (!data) {
    return null;
  }
  const id = typeof data.id === 'string' ? data.id.trim() : '';
  const type = typeof data.type === 'string' ? data.type.trim() : '';
  if (!id || !type) {
    return null;
  }
  const children: PolicyNode[] = [];
  for (const child of Array.isArray(data.children) ? data.children : []) {
    const parsed = parsePolicyNode(child);
    if (parsed) {
      children.push(parsed);
    }
  }
  const claim = Array.isArray(data.claim)
    ? data.claim
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter(Boolean)
    : [];
  const priority =
    typeof data.priority === 'number' && Number.isInteger(data.priority)
      ? clampPolicyPriority(data.priority)
      : undefined;
  return {
    id,
    type,
    label: typeof data.label === 'string' ? data.label : '',
    claim,
    params: asRecord(data.params) ?? {},
    ...(priority ? { priority } : {}),
    children,
  };
}

/** 解析 `policy.get` 返回的文档；空值返回 null（面板按空策略处理）。 */
export function parsePolicyDoc(raw: unknown): PolicyDoc | null {
  const data = asRecord(raw);
  if (!data) {
    return null;
  }
  // 引擎返回规范化文档；兼容裸节点树（顶层就是 type），避免直接喂运行时形状时读成空
  const rootRaw = data.root !== undefined ? data.root : typeof data.type === 'string' ? data : null;
  if (rootRaw === null || rootRaw === undefined) {
    return { version: 1, name: '', meta: {}, root: null };
  }
  const root = parsePolicyNode(rootRaw);
  if (!root) {
    return null;
  }
  return {
    version: typeof data.version === 'number' ? data.version : 1,
    name: typeof data.name === 'string' ? data.name : '',
    meta: asRecord(data.meta) ?? {},
    root,
  };
}

export function serializePolicyNode(node: PolicyNode): Record<string, unknown> {
  const out: Record<string, unknown> = { id: node.id, type: node.type, params: node.params };
  if (node.label) {
    out.label = node.label;
  }
  if (node.claim.length > 0) {
    out.claim = [...node.claim];
  }
  if (node.priority !== undefined && node.priority !== 0) {
    out.priority = node.priority;
  }
  // 引擎：组合/修饰节点必须带 children；叶子不能带 children
  if (policyTypeMeta(node.type).kind !== 'leaf') {
    out.children = node.children.map(serializePolicyNode);
  }
  return out;
}

export function serializePolicyDoc(doc: PolicyDoc): Record<string, unknown> {
  const out: Record<string, unknown> = { version: doc.version };
  if (doc.name) {
    out.name = doc.name;
  }
  if (Object.keys(doc.meta).length > 0) {
    out.meta = doc.meta;
  }
  if (doc.root) {
    out.root = serializePolicyNode(doc.root);
  }
  return out;
}

/**
 * 同级按 `priority` 从大到小稳定排序（相同优先级保持文档顺序）；返回新文档。
 *
 * 与引擎构建规则一致：sequence / selector / random_selector 全部子节点参与；
 * guard 只排执行体（第 1 个条件固定在首位）；其它节点顺序无意义。
 */
export function sortPolicySiblings(doc: PolicyDoc): PolicyDoc {
  if (!doc.root) {
    return doc;
  }
  const sortNode = (node: PolicyNode): PolicyNode => {
    const children = node.children.map(sortNode);
    if (node.type === 'guard' && children.length > 0) {
      const [head, ...body] = children;
      body.sort((a, b) => priorityOf(b) - priorityOf(a));
      return { ...node, children: [head as PolicyNode, ...body] };
    }
    if (PRIORITY_ORDERED_TYPES.has(node.type)) {
      children.sort((a, b) => priorityOf(b) - priorityOf(a));
    }
    return { ...node, children };
  };
  return { ...doc, root: sortNode(doc.root) };
}

export function findPolicyParent(doc: PolicyDoc, id: string | null): PolicyNode | null {
  if (!id || !doc.root || doc.root.id === id) return null;
  const walk = (node: PolicyNode): PolicyNode | null => {
    if (node.children.some((child) => child.id === id)) return node;
    for (const child of node.children) {
      const parent = walk(child);
      if (parent) return parent;
    }
    return null;
  };
  return walk(doc.root);
}

export function findPolicyNode(doc: PolicyDoc, id: string | null): PolicyNode | null {
  if (!id || !doc.root) {
    return null;
  }
  const stack: PolicyNode[] = [doc.root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node) {
      break;
    }
    if (node.id === id) {
      return node;
    }
    stack.push(...node.children);
  }
  return null;
}

/** 树里所有节点（先序深度优先）。 */
export function flattenPolicy(doc: PolicyDoc): PolicyTreeRow[] {
  const rows: PolicyTreeRow[] = [];
  const walk = (node: PolicyNode, depth: number): void => {
    rows.push({ node, depth });
    for (const child of node.children) {
      walk(child, depth + 1);
    }
  };
  if (doc.root) {
    walk(doc.root, 0);
  }
  return rows;
}

export function policyNodeIds(doc: PolicyDoc): Set<string> {
  return new Set(flattenPolicy(doc).map((row) => row.node.id));
}

/**
 * 加一个节点：挂到 `parentId` 下；没给父节点时挂到根（根是组合/空修饰节点才行）。
 * 空策略时新节点直接成为根。加不了返回 `error`，文档不变。
 */
export function addPolicyNode(doc: PolicyDoc, type: string, parentId: string | null = null): PolicyAddResult {
  const node = createPolicyNode(type);
  if (!doc.root) {
    return { doc: { ...doc, root: node }, nodeId: node.id, error: null };
  }
  const selected = parentId ? findPolicyNode(doc, parentId) : null;
  if (parentId && !selected) {
    return { doc, nodeId: null, error: `找不到父节点：${parentId}` };
  }
  if (selected && !canAcceptChild(selected.type, selected.children.length)) {
    return { doc, nodeId: null, error: `「${policyTypeLabel(selected.type)}」不能再加子节点` };
  }
  const parent = selected ?? (canAcceptChild(doc.root.type, doc.root.children.length) ? doc.root : null);
  if (!parent) {
    return { doc, nodeId: null, error: '先选中可加子节点的组合节点' };
  }
  return {
    doc: { ...doc, root: insertPolicyChild(doc.root, parent.id, node) },
    nodeId: node.id,
    error: null,
  };
}

/** 把 `child` 追加到 `parentId` 的子列表末尾（找不到父节点时原样返回，调用方先判定）。 */
export function insertPolicyChild(node: PolicyNode, parentId: string, child: PolicyNode): PolicyNode {
  if (node.id === parentId) {
    return { ...node, children: [...node.children, child] };
  }
  return { ...node, children: node.children.map((item) => insertPolicyChild(item, parentId, child)) };
}

export function updatePolicyNode(doc: PolicyDoc, id: string, patch: PolicyNodePatch): PolicyDoc {
  if (!doc.root) {
    return doc;
  }
  return { ...doc, root: patchNode(doc.root, id, patch) };
}

function patchNode(node: PolicyNode, id: string, patch: PolicyNodePatch): PolicyNode {
  if (node.id === id) {
    const priority = typeof patch.priority === 'number' ? clampPolicyPriority(patch.priority) : undefined;
    return {
      ...node,
      ...(typeof patch.type === 'string' && patch.type ? { type: patch.type } : {}),
      ...(typeof patch.label === 'string' ? { label: patch.label } : {}),
      ...(patch.params && typeof patch.params === 'object' ? { params: patch.params } : {}),
      // 0 = 不参与排序：删掉字段，文档保持干净（引擎把缺省视为 0）
      ...(priority !== undefined ? { priority: priority === 0 ? undefined : priority } : {}),
    };
  }
  return { ...node, children: node.children.map((child) => patchNode(child, id, patch)) };
}

/** 删节点（连同子树）；删掉根节点后策略回到空文档。 */
export function removePolicyNode(doc: PolicyDoc, id: string): PolicyDoc {
  if (!doc.root) {
    return doc;
  }
  if (doc.root.id === id) {
    return { ...doc, root: null };
  }
  return { ...doc, root: removeChild(doc.root, id) };
}

function removeChild(node: PolicyNode, id: string): PolicyNode {
  return {
    ...node,
    children: node.children.filter((child) => child.id !== id).map((child) => removeChild(child, id)),
  };
}

/** 校验镜像引擎存储层规则；返回人类可读原因（空表 = 通过）。 */
export function validatePolicy(doc: PolicyDoc): string[] {
  const errors: string[] = [];
  if (doc.version !== 1) {
    errors.push(`version 必须是 1（收到 ${doc.version}）`);
  }
  if (doc.name.length > MAX_NAME) {
    errors.push(`name 太长（最多 ${MAX_NAME} 字）`);
  }
  if (!doc.root) {
    errors.push('策略树为空：先添加根节点');
    return errors;
  }
  const ids = new Set<string>();
  let count = 0;
  const walk = (node: PolicyNode, depth: number, where: string): void => {
    count += 1;
    if (count > MAX_NODES) {
      errors.push(`节点数超过上限 ${MAX_NODES}`);
      return;
    }
    if (depth > MAX_DEPTH) {
      errors.push(`嵌套超过 ${MAX_DEPTH} 层`);
      return;
    }
    if (!ID_PATTERN.test(node.id)) {
      errors.push(`${where}.id 必须是 1..64 位字母/数字/_/./:/-`);
    } else if (ids.has(node.id)) {
      errors.push(`节点 id 重复：${node.id}`);
    } else {
      ids.add(node.id);
    }
    if (!KNOWN_TYPES.has(node.type)) {
      errors.push(`${where}.type 必须是 ${[...KNOWN_TYPES].join(' / ')}（收到 ${node.type}）`);
    } else {
      const meta = policyTypeMeta(node.type);
      if (meta.kind === 'leaf') {
        if (node.children.length > 0) {
          errors.push(`${where}（${node.type}）是叶子节点，不能有 children`);
        }
      } else if (meta.kind === 'decorator') {
        if (node.children.length !== 1) {
          errors.push(
            `${where}（${node.type}）必须恰好有 1 个子节点（当前 ${node.children.length} 个）`,
          );
        }
      } else {
        const bounds = policyChildBounds(node.type);
        if (node.children.length < bounds.min) {
          errors.push(`${where}（${node.type}）至少需要 ${bounds.min} 个子节点`);
        } else if (Number.isFinite(bounds.max) && node.children.length > bounds.max) {
          errors.push(`${where}（${node.type}）最多 ${bounds.max} 个子节点（当前 ${node.children.length} 个）`);
        }
      }
    }
    if (node.label.length > MAX_LABEL) {
      errors.push(`${where}.label 太长（最多 ${MAX_LABEL} 字）`);
    }
    node.children.forEach((child, index) => walk(child, depth + 1, `${where}.children[${index}]`));
  };
  walk(doc.root, 1, 'root');
  return errors;
}

/* ------------------------------------------------------------------ *
 * 叶子参数词表（compare / skill）
 *
 * 与引擎同口径：
 * - 比较运算符 = `core/policy_engine.py` 的 `COMPARE_OPS`；
 * - 技能 action = `core/actions.py` 的 `ACTION_TYPES`，`tap` 是 `click` 的兼容别名；
 * - 识别条件：`items`（识别器黑板键列表）+ `mode`（all/any），旧单键写法 `key/op/value` 仍可读。
 *   界面只让用户选识别器图片（`detections.<识别器>`），不暴露黑板键。
 *
 * 这里只放**纯逻辑**，中文标签留给界面组件。
 * ------------------------------------------------------------------ */

export const POLICY_COMPARE_OPS = ['eq', 'ne', 'lt', 'le', 'gt', 'ge', 'contains', 'exists'] as const;
export type PolicyCompareOp = (typeof POLICY_COMPARE_OPS)[number];
/** 分数比较只放数值运算符：`exists` 属于「识别到」，`contains` 是字符串包含 */
export const POLICY_NUMERIC_COMPARE_OPS: readonly PolicyCompareOp[] = ['lt', 'le', 'eq', 'ne', 'gt', 'ge'];

export type PolicyBlackboardChannel = 'detections' | 'scores' | 'custom';

export interface PolicyBlackboardKey {
  readonly channel: PolicyBlackboardChannel;
  /** `detections.<label>` / `scores.<label>` 里的 label；自定义键为空串 */
  readonly label: string;
}

/** 把比较键拆成「识别器通道 + 识别器名」；认不出就是自定义黑板键。 */
export function parseBlackboardKey(key: unknown): PolicyBlackboardKey {
  const text = typeof key === 'string' ? key.trim() : '';
  const dot = text.indexOf('.');
  if (dot > 0) {
    const head = text.slice(0, dot);
    const label = text.slice(dot + 1);
    if (label && (head === 'detections' || head === 'scores')) {
      return { channel: head, label };
    }
  }
  return { channel: 'custom', label: '' };
}

/** 识别器通道 → 黑板键：`detections.金币` / `scores.金币`。 */
export function blackboardKeyForRecognizer(
  channel: 'detections' | 'scores',
  label: string,
): string {
  return `${channel}.${label.trim()}`;
}

/** 黑板值文本 → 参数值：数字/布尔按字面量，其余当字符串（空串保留空串）。 */
export function parsePolicyValue(text: string): string | number | boolean {
  const trimmed = text.trim();
  if (trimmed === 'true') {
    return true;
  }
  if (trimmed === 'false') {
    return false;
  }
  if (trimmed === '') {
    return '';
  }
  const numeric = Number(trimmed);
  if (Number.isFinite(numeric)) {
    return numeric;
  }
  return text;
}

/** 参数值 → 输入框文本；对象/数组按 JSON 显示（`contains` 之类的复合值不丢信息）。 */
export function formatPolicyValue(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (value === null || value === undefined) {
    return '';
  }
  try {
    return JSON.stringify(value);
  } catch {
    return '';
  }
}

/** 点击家族（同一套 target/坐标定位；长按多一个 duration_ms）。 */
export const POLICY_CLICK_ACTION_TYPES = ['click', 'tap', 'double_click', 'long_press'] as const;

/** 技能叶子可选的动作类型（`tap` 与 `click` 等价，读旧文件时原样保留）。 */
export const POLICY_SKILL_ACTION_TYPES = [
  'click',
  'tap',
  'double_click',
  'long_press',
  'touch',
  'swipe',
  'key',
  'text',
  'delay',
  'nav_locate',
  'nav_move_to',
] as const;
export type PolicySkillActionType = (typeof POLICY_SKILL_ACTION_TYPES)[number];

/** 把未知值收窄成普通对象（结构化字段共用；数组/null 一律当空对象）。 */
export function asPolicyRecord(value: unknown): Record<string, unknown> | null {
  return asRecord(value);
}

/* ------------------------------------------------------------------ *
 * 排序与换父节点（纯函数）
 *
 * 规则：
 * - 根节点没有同级，不能移动/换父；
 * - 兄弟移动只交换相邻两项，不改变树形状；
 * - 换父节点要过三道闸：目标能收子节点（叶子/已满的修饰节点不行）、
 *   目标不在自己的子树里（否则成环）、旧父节点不能被掏空（组合/修饰节点都要求至少 1 个子节点）。
 * ------------------------------------------------------------------ */

export type PolicyMoveDirection = 'up' | 'down';

export interface PolicyMoveResult {
  readonly doc: PolicyDoc;
  /** 真的换了位置才 true；被挡住时 `doc` 是原对象（引用不变） */
  readonly moved: boolean;
  /** 挡住的理由（界面直接显示，不弹窗）；成功/无操作时为 null */
  readonly error: string | null;
}

export interface PolicyMoveCapabilities {
  readonly canMoveUp: boolean;
  readonly canMoveDown: boolean;
}

/** 换父节点的候选：组合节点、以及还没有子节点的修饰节点（叶子不出现）。 */
export interface PolicyParentOption {
  readonly id: string;
  readonly type: string;
  readonly label: string;
  readonly depth: number;
  /** 已经是当前父节点（下拉里显示当前值，选中它不产生修改） */
  readonly current: boolean;
}

/** 节点在树里的位置：`parent` 为 null 表示它就是根。 */
function locatePolicyNode(
  doc: PolicyDoc,
  id: string,
): { readonly parent: PolicyNode | null; readonly index: number } | null {
  if (!doc.root) {
    return null;
  }
  if (doc.root.id === id) {
    return { parent: null, index: 0 };
  }
  const walk = (node: PolicyNode): { parent: PolicyNode; index: number } | null => {
    const index = node.children.findIndex((child) => child.id === id);
    if (index >= 0) {
      return { parent: node, index };
    }
    for (const child of node.children) {
      const found = walk(child);
      if (found) {
        return found;
      }
    }
    return null;
  };
  return walk(doc.root);
}

/** 目标子树里是否包含某个 id（用来判断"会不会成环"）。 */
function subtreeContains(node: PolicyNode, id: string): boolean {
  return node.children.some((child) => child.id === id || subtreeContains(child, id));
}

export function policyMoveCapabilities(doc: PolicyDoc, id: string | null): PolicyMoveCapabilities {
  const blocked: PolicyMoveCapabilities = { canMoveUp: false, canMoveDown: false };
  if (!id) {
    return blocked;
  }
  const located = locatePolicyNode(doc, id);
  if (!located?.parent) {
    return blocked;
  }
  return {
    canMoveUp: located.index > 0,
    canMoveDown: located.index < located.parent.children.length - 1,
  };
}

export function movePolicyNode(
  doc: PolicyDoc,
  id: string,
  direction: PolicyMoveDirection,
): PolicyMoveResult {
  const located = locatePolicyNode(doc, id);
  if (!located) {
    return { doc, moved: false, error: doc.root ? `找不到节点：${id}` : '策略树为空' };
  }
  if (!located.parent) {
    return { doc, moved: false, error: '根节点没有同级节点' };
  }
  const target = direction === 'up' ? located.index - 1 : located.index + 1;
  if (target < 0) {
    return { doc, moved: false, error: '已经是第一个子节点' };
  }
  if (target >= located.parent.children.length) {
    return { doc, moved: false, error: '已经是最后一个子节点' };
  }
  const parent = located.parent;
  const children = [...parent.children];
  const movedNode = children[located.index];
  const swapped = children[target];
  if (!movedNode || !swapped) {
    return { doc, moved: false, error: '找不到节点' };
  }
  children[located.index] = swapped;
  children[target] = movedNode;
  const nextParent: PolicyNode = { ...parent, children };
  return { doc: { ...doc, root: replacePolicyNode(doc.root, parent.id, nextParent) }, moved: true, error: null };
}

/** 空装饰节点拖到别的节点上：把目标节点包成自己的子节点（结果取反 → 识别条件 这种）。 */
export function wrapPolicyNode(doc: PolicyDoc, decoratorId: string, targetId: string): PolicyMoveResult {
  if (decoratorId === targetId) {
    return { doc, moved: false, error: null };
  }
  const decorator = findPolicyNode(doc, decoratorId);
  const target = findPolicyNode(doc, targetId);
  if (!decorator || !target) {
    return { doc, moved: false, error: '找不到节点' };
  }
  if (policyTypeMeta(decorator.type).kind !== 'decorator') {
    return { doc, moved: false, error: '只有装饰节点能包住别的节点' };
  }
  if (decorator.children.length !== 0) {
    return { doc, moved: false, error: '这个装饰节点已经有子节点了' };
  }
  if (target.id === doc.root?.id) {
    return { doc, moved: false, error: '根节点不能被包' };
  }
  if (subtreeContains(target, decoratorId)) {
    return { doc, moved: false, error: '不能包住自己的父节点（会成环）' };
  }
  const detached = removePolicyNode(doc, decoratorId);
  const parent = findPolicyParent(detached, targetId);
  if (!parent) {
    return { doc, moved: false, error: '找不到目标节点的父节点' };
  }
  const index = parent.children.findIndex((child) => child.id === targetId);
  if (index < 0) {
    return { doc, moved: false, error: '找不到节点' };
  }
  const wrapped: PolicyNode = { ...decorator, children: [target] };
  const children = parent.children.map((child, position) => (position === index ? wrapped : child));
  const nextParent: PolicyNode = { ...parent, children };
  return {
    doc: { ...detached, root: replacePolicyNode(detached.root, parent.id, nextParent) },
    moved: true,
    error: null,
  };
}

/** 同级拖动排序：按画布上从左到右的位置重排这组兄弟（左边先执行）。 */
export function reorderPolicyChildren(
  doc: PolicyDoc,
  parentId: string,
  orderedIds: readonly string[],
): PolicyMoveResult {
  const parent = findPolicyNode(doc, parentId);
  if (!parent) {
    return { doc, moved: false, error: '找不到父节点' };
  }
  const byId = new Map(parent.children.map((child) => [child.id, child]));
  if (orderedIds.length !== parent.children.length || orderedIds.some((id) => !byId.has(id))) {
    return { doc, moved: false, error: '排序结果和子节点对不上' };
  }
  const current = parent.children.map((child) => child.id);
  if (current.every((id, index) => id === orderedIds[index])) {
    return { doc, moved: false, error: null };
  }
  const children = orderedIds.map((id) => byId.get(id)!).filter(Boolean);
  const nextChildren = children.some((child) => (child.priority ?? 0) !== 0)
    ? children.map((child, index) => ({ ...child, priority: children.length - index }))
    : children;
  const nextParent: PolicyNode = { ...parent, children: nextChildren };
  return {
    doc: { ...doc, root: replacePolicyNode(doc.root, parent.id, nextParent) },
    moved: true,
    error: null,
  };
}

/** 把 `node.id === id` 的那个节点换成 `next`（浅拷贝链，其余节点引用不变）。 */
function replacePolicyNode(node: PolicyNode | null, id: string, next: PolicyNode): PolicyNode | null {
  if (!node) {
    return null;
  }
  if (node.id === id) {
    return next;
  }
  return { ...node, children: node.children.map((child) => replacePolicyNode(child, id, next) ?? child) };
}

/** 当前节点能换到哪些父节点下（含当前父节点，供下拉显示当前值）。 */
export function listPolicyParentOptions(doc: PolicyDoc, id: string | null): PolicyParentOption[] {
  if (!id || !doc.root || doc.root.id === id) {
    return [];
  }
  const located = locatePolicyNode(doc, id);
  if (!located) {
    return [];
  }
  const currentParentId = located.parent?.id ?? null;
  const moving = findPolicyNode(doc, id);
  if (!moving) {
    return [];
  }
  const options: PolicyParentOption[] = [];
  for (const row of flattenPolicy(doc)) {
    const { node } = row;
    // 自己和自己的子树都不能当父节点（会成环）
    if (node.id === id || subtreeContains(moving, node.id)) {
      continue;
    }
    const current = node.id === currentParentId;
    // 候选必须能再收一个孩子；当前父节点无条件保留（它是下拉里的当前值）
    if (!current && !canAcceptChild(node.type, node.children.length)) {
      continue;
    }
    options.push({
      id: node.id,
      type: node.type,
      label: policyNodeDisplayLabel(node),
      depth: row.depth,
      current,
    });
  }
  return options;
}

/** 换父节点被挡住的原因；null = 这次换父是合法操作（含"已经在该父节点下"的空操作）。 */
export function policyReparentBlockedReason(
  doc: PolicyDoc,
  id: string,
  parentId: string,
): string | null {
  if (!doc.root) {
    return '策略树为空';
  }
  if (doc.root.id === id) {
    return '根节点不能换父节点';
  }
  const located = locatePolicyNode(doc, id);
  if (!located) {
    return `找不到节点：${id}`;
  }
  const target = findPolicyNode(doc, parentId);
  if (!target) {
    return `找不到父节点：${parentId}`;
  }
  if (target.id === id) {
    return '不能把节点移到它自己下面';
  }
  const node = findPolicyNode(doc, id);
  if (!node) {
    return `找不到节点：${id}`;
  }
  // 目标在自己的子树里 → 移过去会成环
  if (subtreeContains(node, target.id)) {
    return '不能把节点移到它自己的子节点下面（会成环）';
  }
  if (located.parent?.id === target.id) {
    return null;
  }
  const parent = located.parent;
  if (!parent) {
    return '根节点不能换父节点';
  }
  // 组合节点至少 min 个子节点、修饰节点恰好 1 个：把子节点挪走会让旧父节点不合法
  const minChildren = policyChildBounds(parent.type).min;
  if (parent.children.length <= minChildren) {
    return `「${policyTypeLabel(parent.type)}」至少要保留 ${minChildren} 个子节点`;
  }
  if (!canAcceptChild(target.type, target.children.length)) {
    return `「${policyTypeLabel(target.type)}」不能再加子节点`;
  }
  return null;
}

/** 把节点挂到另一个父节点下（追加到子列表末尾）。 */
export function reparentPolicyNode(doc: PolicyDoc, id: string, parentId: string): PolicyMoveResult {
  const reason = policyReparentBlockedReason(doc, id, parentId);
  if (reason) {
    return { doc, moved: false, error: reason };
  }
  if (!doc.root) {
    return { doc, moved: false, error: '策略树为空' };
  }
  const located = locatePolicyNode(doc, id);
  const target = findPolicyNode(doc, parentId);
  const node = findPolicyNode(doc, id);
  if (!located?.parent || !target || !node) {
    return { doc, moved: false, error: `找不到节点：${id}` };
  }
  // 已经在目标父节点下：不产生修改，也不算失败
  if (located.parent.id === target.id) {
    return { doc, moved: false, error: null };
  }
  const detached = removePolicyNode(doc, id);
  if (!detached.root) {
    return { doc, moved: false, error: '策略树为空' };
  }
  return {
    doc: { ...detached, root: insertPolicyChild(detached.root, target.id, node) },
    moved: true,
    error: null,
  };
}

/**
 * 旧文档迁移：根节点不是 `root` 时在外面包一层透明 Root（对齐 Unreal 的 Root 入口）。
 *
 * 返回 `{ doc, migrated }`；`migrated=true` 时调用方应把新文档落盘（一次迁移）。
 * 已有 `root` 类型或空文档原样返回。
 */
export function migrateLegacyRoot(doc: PolicyDoc): { doc: PolicyDoc; migrated: boolean } {
  if (!doc.root || doc.root.type === 'root') {
    return { doc, migrated: false };
  }
  const ids: string[] = [];
  const collect = (node: PolicyNode): void => {
    ids.push(node.id);
    node.children.forEach(collect);
  };
  collect(doc.root);
  // 入口 id 固定用 p_root；旧根恰好也叫 p_root 时把它改成默认选择器 id，避免重复
  let child = doc.root;
  if (ids.includes('p_root')) {
    const taken = new Set(ids);
    let renamed = 'p_root_fallback';
    let suffix = 2;
    while (taken.has(renamed)) {
      renamed = `p_root_fallback_${suffix++}`;
    }
    child = { ...doc.root, id: renamed };
  }
  return {
    doc: {
      ...doc,
      root: {
        id: 'p_root',
        type: 'root',
        label: '根',
        claim: [],
        params: {},
        children: [child],
      },
    },
    migrated: true,
  };
}
