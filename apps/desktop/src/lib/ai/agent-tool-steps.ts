/**
 * AI 写工作流时的纯逻辑：类型别名、参数归一化、块结构补齐、识别器引用校验。
 *
 * 不碰 store / rpc，只吃 FlowStep / GraphPayload。
 */
import { FLOW_STEP_TYPES, isKnownFlowStepType } from '@/lib/flow/flow-step-meta';
import type { GraphPayload } from '@/lib/rpc';
import type { FlowStep } from '@/types';

import { asText } from './agent-tool-utils';

const TYPE_ALIASES: Record<string, string> = {
  tap_template: 'click',
  tap_image: 'click',
  click_image: 'click',
  click_template: 'click',
  image_click: 'click',
  tap: 'click',
  swipe_gesture: 'swipe',
  press_key: 'key',
  key_press: 'key',
  input_text: 'text',
  type_text: 'text',
  wait_image: 'wait',
  wait_for_image: 'wait',
  delay_seconds: 'delay',
  condition: 'cond',
  if: 'cond',
  then: 'else',
  else_branch: 'else',
  cond_end: 'condend',
  loop_start: 'loop',
  loop_end: 'loopend',
  end_flow: 'end',
};

function normalizeStepParams(type: string, raw: Record<string, unknown>): Record<string, unknown> {
  const params = { ...raw };
  if (type === 'click') {
    const rec = params.rec ?? params.template ?? params.image ?? params.label ?? params.target;
    if (asText(rec)) {
      params.by = 'recognizer';
      params.rec = asText(rec);
      for (const key of ['template', 'image', 'label', 'target']) {
        delete params[key];
      }
    } else if (params.x !== undefined && params.y !== undefined) {
      params.by = 'coord';
    } else {
      params.by = 'recognizer';
      params.rec = '';
    }
    if (params.event === undefined) {
      params.event = 'click';
    }
  }
  if (type === 'key') {
    params.value = params.value ?? params.key;
    delete params.key;
  }
  if (type === 'text') {
    params.value = params.value ?? params.text;
    delete params.text;
  }
  if (type === 'delay' && params.ms === undefined) {
    const seconds = Number(params.seconds);
    if (Number.isFinite(seconds)) {
      params.ms = Math.max(0, Math.round(seconds * 1000));
    }
    delete params.seconds;
  }
  return params;
}

/**
 * 自动补齐/修正块结构：AI 经常只写块头、不写或写错结束标记的 `back`。
 * - condend/loopend/parallelend 自动指向最近未关闭的同类型块；
 * - 没有匹配块头的结束标记、孤立的 else/loopbreak 直接丢掉；
 * - 文件末尾还开着的 cond/loop 自动补结束标记。
 */
export function balanceBlockStructure(steps: readonly FlowStep[]): FlowStep[] {
  const used = new Set(steps.map((step) => step.id));
  let seq = 1;
  const uniqueId = (base: string): string => {
    let id = base;
    while (used.has(id)) {
      id = `${base}_${seq++}`;
    }
    used.add(id);
    return id;
  };
  const out: FlowStep[] = [];
  const stack: { kind: 'cond' | 'loop' | 'parallel'; id: string; elseSeen: boolean; branches: number }[] = [];
  const endKind = { condend: 'cond', loopend: 'loop', parallelend: 'parallel' } as const;

  for (const step of steps) {
    const params = { ...(step.params ?? {}) };
    if (step.type === 'cond' || step.type === 'loop' || step.type === 'parallel') {
      stack.push({ kind: step.type, id: step.id, elseSeen: false, branches: 0 });
      out.push({ ...step, params });
      continue;
    }
    if (step.type === 'else') {
      const top = stack.at(-1);
      if (top?.kind === 'cond' && !top.elseSeen) {
        top.elseSeen = true;
        out.push({ ...step, params });
      }
      continue;
    }
    if (step.type === 'parallelbranch') {
      const top = stack.at(-1);
      if (top?.kind === 'parallel') {
        top.branches += 1;
        params.parallel = top.id;
        params.branch = top.branches;
        out.push({ ...step, params });
      }
      continue;
    }
    if (step.type === 'condend' || step.type === 'loopend' || step.type === 'parallelend') {
      const kind = endKind[step.type];
      const top = stack.at(-1);
      if (top?.kind === kind) {
        if (kind === 'parallel') {
          params.parallel = top.id;
        } else {
          params.back = top.id;
        }
        stack.pop();
        out.push({ ...step, params });
      }
      continue;
    }
    if (step.type === 'loopbreak' && !stack.some((item) => item.kind === 'loop')) {
      continue;
    }
    out.push({ ...step, params });
  }

  while (stack.length > 0) {
    const top = stack.pop()!;
    if (top.kind === 'parallel' && top.branches < 2) {
      continue;
    }
    const id = uniqueId(`${top.id}_end`);
    out.push({
      id,
      type: top.kind === 'parallel' ? 'parallelend' : top.kind === 'cond' ? 'condend' : 'loopend',
      params: top.kind === 'parallel' ? { parallel: top.id } : { back: top.id },
    });
  }
  return out;
}

/**
 * AI 给的 steps 里常带 `params._out`（从 read_workflow 抄回来的旧连线）或没有 id：
 * 直接存会让画布一条线都画不出来。这里统一清洗：
 * - 去掉 `_out` / `_pendingLink`，让画布按步骤顺序自动连线（legacy 推导，和旧文件一致）；
 * - 常见错名（tap_template / click_image / press_key…）映射到引擎认识的类型；
 * - 补/去重 id，保证节点和连线都能对上；不认识的类型直接报错并列出可用类型。
 */
export function sanitizeAiSteps(rawSteps: readonly unknown[]): FlowStep[] {
  const used = new Set<string>();
  return rawSteps
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    .map((item, index) => {
      const params =
        item.params && typeof item.params === 'object' ? { ...(item.params as Record<string, unknown>) } : {};
      delete params._out;
      delete params._pendingLink;
      const rawType = asText(item.type).trim().toLowerCase();
      const type = TYPE_ALIASES[rawType] ?? rawType;
      if (!isKnownFlowStepType(type)) {
        throw new Error(`不认识的步骤类型「${rawType || '(空)'}」。可用类型：${FLOW_STEP_TYPES.join(' / ')}`);
      }
      let id = asText(item.id).trim() || `s_${index + 1}`;
      while (used.has(id)) {
        id = `${id}_${index + 1}`;
      }
      used.add(id);
      return {
        id,
        type,
        params: normalizeStepParams(type, params),
      };
    });
}

function stepRecognizerRefs(step: FlowStep): string[] {
  const params = step.params ?? {};
  const labels: string[] = [];
  if (step.type === 'cond') {
    const groups = params.groups;
    if (Array.isArray(groups)) {
      for (const group of groups) {
        const all = (group as { all?: unknown }).all;
        if (Array.isArray(all)) {
          labels.push(...all.map((item) => asText(item)).filter(Boolean));
        }
      }
    }
    if (labels.length === 0) {
      labels.push(asText(params.rec));
    }
  } else if (step.type === 'wait') {
    labels.push(asText(params.rec));
  } else if (step.type === 'click' || step.type === 'hold') {
    if (params.by === 'recognizer' || asText(params.rec)) {
      labels.push(asText(params.rec));
    }
  }
  return labels.map((label) => label.trim()).filter(Boolean);
}

/** AI 常编造识别器标签；保存前先对照当前图里的 recognizers，给出可操作的错误。 */
export function validateRecognizerRefs(steps: readonly FlowStep[], graph: GraphPayload): void {
  const available = Object.keys(graph.recognizers ?? {});
  for (const [index, step] of steps.entries()) {
    for (const label of stepRecognizerRefs(step)) {
      if (!available.includes(label)) {
        const hint =
          available.length > 0 ? `当前可用识别器：${available.join('、')}` : '当前工作流还没有识别器';
        throw new Error(
          `第 ${index + 1} 步引用了不存在的识别器「${label}」。${hint}。` +
            `先用 create_template 从画面录制这个模板，或把该步骤改成坐标点击，再重新 write_workflow。`,
        );
      }
    }
  }
}
