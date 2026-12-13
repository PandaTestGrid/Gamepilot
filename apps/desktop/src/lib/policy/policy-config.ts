/**
 * 策略树可运行性检查：结构校验（`validatePolicy`）+ 叶子参数必须真的能跑 +
 * 新节点的参数范围（重试次数、秒数、循环次数）。
 *
 * **运行前**用它拦住「结构没搭完 / 条件还没选图 / 动作缺字段 / 参数越界」，避免跑一份不完整的树；
 * 存储层不拦草稿（编辑器实时保存，结构没搭完也照常写 policy.json）。
 * 中文原因直接显示在面板错误条或详情面板。
 */
import { navigationActionIssues } from './policy-navigation';
import { conditionItemsOf, recognizerLabelOfKey } from './policy-condition';
import {
  POLICY_CLICK_ACTION_TYPES,
  POLICY_SKILL_ACTION_TYPES,
  asPolicyRecord,
  findPolicyNode,
  flattenPolicy,
  validatePolicy,
} from './policy-model';
import { policyChildBounds, policyNodeDisplayLabel } from './policy-meta';
import type { PolicyDoc, PolicyNode } from './types';

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function skillIssues(node: PolicyNode, label: string): string[] {
  const action = asPolicyRecord(node.params.action) ?? {};
  if (Object.keys(action).length === 0) {
    return [`「${label}」还没有配置动作`];
  }
  const kind = typeof action.type === 'string' ? action.type : 'click';
  if (!(POLICY_SKILL_ACTION_TYPES as readonly string[]).includes(kind)) {
    return [`「${label}」的动作类型不支持：${kind}`];
  }
  if (kind === 'nav_locate' || kind === 'nav_move_to') {
    return navigationActionIssues(action).map(issue => `「${label}」${issue}`);
  }
  const target = typeof action.target === 'string' ? action.target.trim() : '';
  if ((POLICY_CLICK_ACTION_TYPES as readonly string[]).includes(kind)) {
    if (!target && !(finiteNumber(action.x) !== null && finiteNumber(action.y) !== null)) {
      return [`「${label}」点击动作缺目标或坐标`];
    }
    if (kind === 'long_press') {
      const duration = finiteNumber(action.duration_ms);
      if (duration === null || duration <= 0) {
        return [`「${label}」长按动作缺按住时长`];
      }
    }
    return [];
  }
  if (kind === 'touch') {
    const phase = typeof action.phase === 'string' ? action.phase : '';
    if (phase !== 'down' && phase !== 'move' && phase !== 'up') {
      return [`「${label}」触点动作缺触点类型（按下/移动/松开）`];
    }
    if (finiteNumber(action.x) === null || finiteNumber(action.y) === null) {
      return [`「${label}」触点动作缺坐标`];
    }
    return [];
  }
  if (kind === 'key') {
    const name = typeof action.name === 'string' ? action.name : '';
    return name.trim() ? [] : [`「${label}」按键动作缺按键名`];
  }
  if (kind === 'text') {
    return typeof action.text === 'string' ? [] : [`「${label}」输入文字动作缺文本`];
  }
  if (kind === 'swipe') {
    const to = action.to;
    const validTo =
      Array.isArray(to) && to.length === 2 && to.every((point) => finiteNumber(point) !== null);
    return finiteNumber(action.x) !== null && finiteNumber(action.y) !== null && validTo
      ? []
      : [`「${label}」滑动动作缺起点或终点`];
  }
  if (kind === 'delay') {
    const duration = finiteNumber(action.duration_ms);
    return duration !== null && duration > 0 ? [] : [`「${label}」延时动作缺时长`];
  }
  return [`「${label}」的动作类型不支持：${kind}`];
}

function conditionIssues(node: PolicyNode, label: string): string[] {
  const items = conditionItemsOf(node.params);
  if (items.length === 0 || items.some((item) => item.key.length === 0)) {
    return [`「${label}」还没有选识别器`];
  }
  if (items.some((item) => recognizerLabelOfKey(item.key) === '')) {
    return [`「${label}」的识别条件只能绑定识别器图片`];
  }
  const mode = node.params.mode;
  if (mode !== undefined && mode !== 'all' && mode !== 'any') {
    return [`「${label}」的判断方式只能是 且 / 或`];
  }
  return [];
}

function secondsIssues(node: PolicyNode, label: string, key = 'seconds'): string[] {
  const value = finiteNumber(node.params[key]);
  if (value === null || value <= 0) {
    return [`「${label}」的秒数必须大于 0`];
  }
  return [];
}

/**
 * 当前节点的参数范围问题（不含文档级结构错误；详情面板直接显示在选中节点下）。
 * 结构问题由 `policyNodeStructureIssues` 单独给出，保存时 `validatePolicy` 再统一拦。
 */
function paramIssues(node: PolicyNode): string[] {
  const label = policyNodeDisplayLabel(node);
  switch (node.type) {
    case 'compare':
      return conditionIssues(node, label);
    case 'skill':
      return skillIssues(node, label);
    case 'parallel': {
      const mode = node.params.mode;
      return mode === undefined || mode === 'all' || mode === 'any'
        ? []
        : [`「${label}」的完成条件只能是 全部成功 / 任一成功`];
    }
    case 'timeout':
    case 'cooldown':
    case 'delay':
      return secondsIssues(node, label);
    case 'retry': {
      const issues: string[] = [];
      const retries = finiteNumber(node.params.retries);
      if (retries === null || retries < 0 || !Number.isInteger(retries)) {
        issues.push(`「${label}」的重试次数必须是非负整数`);
      }
      const cooldown = finiteNumber(node.params.cooldown);
      if (cooldown === null || cooldown < 0) {
        issues.push(`「${label}」的重试间隔不能为负`);
      }
      return issues;
    }
    case 'until': {
      const raw = node.params.max_iterations;
      const iterations = finiteNumber(raw);
      if (
        iterations === null ||
        !Number.isInteger(iterations) ||
        iterations < 0 ||
        iterations > 10_000
      ) {
        return [`「${label}」的循环次数必须是 0..10000 的整数（0 表示不限）`];
      }
      return [];
    }
    default:
      return [];
  }
}

/** 当前节点自身的结构问题（子节点数量不对）。 */
export function policyNodeStructureIssues(node: PolicyNode): string[] {
  const label = policyNodeDisplayLabel(node);
  const bounds = policyChildBounds(node.type);
  if (node.children.length < bounds.min) {
    return [`「${label}」至少需要 ${bounds.min} 个子节点`];
  }
  if (node.children.length > bounds.max) {
    return [`「${label}」必须恰好有 ${bounds.max} 个子节点（当前 ${node.children.length} 个）`];
  }
  return [];
}

/** 选中节点的全部问题：结构 + 参数（详情面板用）。 */
export function policyNodeIssues(doc: PolicyDoc, nodeId: string | null): string[] {
  if (!nodeId) {
    return [];
  }
  const node = findPolicyNode(doc, nodeId);
  if (!node) {
    return [];
  }
  return [...policyNodeStructureIssues(node), ...paramIssues(node)];
}

/** 所有节点的参数范围问题（文档级；结构问题由 `validatePolicy` 负责）。 */
export function policyParamIssues(doc: PolicyDoc): string[] {
  const issues: string[] = [];
  for (const { node } of flattenPolicy(doc)) {
    issues.push(...paramIssues(node));
  }
  return issues;
}

/** 保存/运行前的全部阻断原因；空表 = 可以跑。 */
export function policyConfigIssues(doc: PolicyDoc): string[] {
  const issues = validatePolicy(doc);
  if (!doc.root) {
    return issues;
  }
  issues.push(...policyParamIssues(doc));
  return issues;
}
