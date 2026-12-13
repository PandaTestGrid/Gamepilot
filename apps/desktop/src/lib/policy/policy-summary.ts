/**
 * 节点参数摘要：节点卡与详情面板共用的一行中文短句。
 *
 * 只描述真正会跑的参数，不重复类型名；空参数返回空串（卡片据此不占一行）。
 */
import { conditionSummary } from './policy-condition';
import { POLICY_CLICK_ACTION_TYPES, asPolicyRecord } from './policy-model';
import type { PolicyNode } from './types';

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** 秒数尽量短：整数不带小数点。 */
export function policySecondsLabel(value: unknown, fallback: number): string {
  const seconds = numberOr(value, fallback);
  return `${Number.isInteger(seconds) ? seconds : Number(seconds.toFixed(2))} 秒`;
}

function coordLabel(value: unknown, fallback: number): string {
  const number = numberOr(value, fallback);
  return String(Number(number.toFixed(3)));
}

/** 动作叶子摘要：点击 / 双击 / 长按 / 触点 / 按键 / 文字 / 滑动 / 延时。 */
export function policySkillSummary(actionValue: unknown): string {
  const action = asPolicyRecord(actionValue) ?? {};
  const kind = text(action.type) || 'click';
  if ((POLICY_CLICK_ACTION_TYPES as readonly string[]).includes(kind)) {
    const verb = kind === 'double_click' ? '双击' : kind === 'long_press' ? '长按' : '点击';
    const target = text(action.target);
    if (target) {
      return `${verb} ${target}`;
    }
    if (typeof action.x === 'number' && typeof action.y === 'number') {
      const suffix =
        kind === 'long_press' ? ` · ${numberOr(action.duration_ms, 600)}ms` : '';
      return `${verb} (${coordLabel(action.x, 0.5)}, ${coordLabel(action.y, 0.5)})${suffix}`;
    }
    return `${verb} 未配置`;
  }
  if (kind === 'touch') {
    const phase = text(action.phase);
    const phaseLabel = phase === 'move' ? '移动' : phase === 'up' ? '松开' : '按下';
    const target = text(action.target);
    if (target) {
      return `${phaseLabel} ${target}`;
    }
    if (typeof action.x === 'number' && typeof action.y === 'number') {
      return `${phaseLabel} (${coordLabel(action.x, 0.5)}, ${coordLabel(action.y, 0.5)})`;
    }
    return `${phaseLabel} 未配置`;
  }
  if (kind === 'key') {
    const name = text(action.name) || (typeof action.value === 'string' ? action.value.trim() : '');
    return name ? `按键 ${name}` : '按键 未配置';
  }
  if (kind === 'text') {
    const content = text(action.text) || (typeof action.value === 'string' ? action.value : '');
    return content ? `文字 ${content}` : '文字 未配置';
  }
  if (kind === 'swipe') {
    const to = action.to;
    if (Array.isArray(to) && to.length === 2) {
      return `滑动 (${coordLabel(action.x, 0.5)}, ${coordLabel(action.y, 0.8)}) → (${coordLabel(to[0], 0.5)}, ${coordLabel(to[1], 0.2)})`;
    }
    return '滑动 未配置';
  }
  if (kind === 'nav_locate') return text(action.map_id) ? `定位角色 · ${text(action.map_id)}` : '定位角色 未配置';
  if (kind === 'nav_move_to') return text(action.waypoint_id) ? `移动到路点 · ${text(action.waypoint_id)}${action.calibrated === true ? '' : ' · 未校准'}` : '移动到路点 未配置';
  if (kind === 'delay') {
    const ms = numberOr(action.duration_ms, 0);
    return ms > 0 ? `延时 ${ms} 毫秒` : '延时 未配置';
  }
  return kind;
}

/** 节点卡/详情共用摘要；无参数的节点返回空串。 */
export function policyNodeSummary(node: PolicyNode): string {
  switch (node.type) {
    case 'compare':
      return conditionSummary(node.params);
    case 'skill':
      return policySkillSummary(node.params.action);
    case 'parallel':
      return node.params.mode === 'any' ? '任一成功' : '全部成功';
    case 'retry': {
      const retries = numberOr(node.params.retries, 2);
      const cooldown = numberOr(node.params.cooldown, 0);
      return cooldown > 0
        ? `重试 ${retries} 次 · 间隔 ${policySecondsLabel(cooldown, 0)}`
        : `重试 ${retries} 次`;
    }
    case 'timeout':
      return `超时 ${policySecondsLabel(node.params.seconds, 2)}`;
    case 'cooldown':
      return `冷却 ${policySecondsLabel(node.params.seconds, 1)}`;
    case 'delay':
      return `延迟 ${policySecondsLabel(node.params.seconds, 1)}`;
    case 'until': {
      const max = numberOr(node.params.max_iterations, 0);
      return max > 0 ? `最多 ${max} 次` : '不限次数';
    }
    case 'guard':
      return `条件后执行 ${Math.max(0, node.children.length - 1)} 步`;
    default:
      return '';
  }
}
