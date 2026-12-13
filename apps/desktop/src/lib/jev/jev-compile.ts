/**
 * Jev 积木图 ⇄ `JevAutomation`（工作流目录下的 `jev.json`）的双向转换与校验。
 *
 * 编辑器只认「积木 + 连线」：
 * - 问题积木（选择 / 是/否）的 `answer` 输出；
 * - 动作积木的 `target`（点击目标）或 `direction`（滑动方向）输入；
 * - 停止积木的 `stop` 输入。
 *
 * 编译时把连线还原成引擎契约里的 `actions[].target/direction = {kind:'answer',questionId}`
 * 和 `stop.questionId`；反编译时按同样的连线规则把 config 还原成积木图。
 * 校验原因一律中文，直接显示在面板错误条。
 */
import type {
  JevAction,
  JevAutomation,
  JevChoiceOption,
  JevQuestion,
  JevSwipeDirection,
  JevTargetRef,
} from './types';

import { DEFAULT_JEV_AUTOMATION } from './types';

export type JevQuestionMode = 'choice' | 'noul';
export type JevActionKind = 'tap' | 'swipe' | 'wait';
export type JevTargetKind = 'fixed-label' | 'fixed-point' | 'answer';
export type JevDirectionKind = 'fixed' | 'answer';
/** 滑动起点的来源：屏幕中心 / 固定坐标 / 来自问题答案 */
export type JevFromKind = 'center' | 'fixed-point' | 'answer';
export type JevToKind = 'none' | 'fixed-point' | 'answer';
/** 积木的输入端口；`answer` 输出端口固定只有一个（由连线方向表达）。 */
export type JevEdgePort = 'target' | 'direction' | 'from' | 'to' | 'stop';
export type JevBlockKind = 'question' | 'action' | 'stop';
export type JevBlockPreset =
  | 'choice-question'
  | 'noul-question'
  | 'tap'
  | 'swipe'
  | 'wait'
  | 'stop';

export interface JevQuestionBlock {
  readonly id: string;
  readonly kind: 'question';
  readonly mode: JevQuestionMode;
  readonly instructions: string;
  readonly description?: string;
  /** choice 专用：固定选项 / 运行时用画面元素展开 */
  readonly optionsKind: 'fixed' | 'elements';
  readonly options: readonly JevChoiceOption[];
}

export interface JevActionBlock {
  readonly id: string;
  readonly kind: 'action';
  readonly actionKind: JevActionKind;
  readonly label: string;
  readonly description?: string;
  readonly targetKind: JevTargetKind;
  readonly targetLabel: string;
  readonly x: number;
  readonly y: number;
  readonly directionKind: JevDirectionKind;
  readonly direction: JevSwipeDirection;
  /** swipe 起点来源 */
  readonly fromKind: JevFromKind;
  readonly fromX: number;
  readonly fromY: number;
  /** swipe 终点来源（给了 to 就不再按 direction+距离算） */
  readonly toKind: JevToKind;
  readonly toX: number;
  readonly toY: number;
  readonly ms: number;
}

export interface JevStopBlock {
  readonly id: string;
  readonly kind: 'stop';
  readonly threshold: number;
  readonly description?: string;
}

export type JevBlock = JevQuestionBlock | JevActionBlock | JevStopBlock;

export interface JevEdge {
  readonly id: string;
  readonly source: string;
  readonly target: string;
  readonly sourceHandle: 'answer';
  readonly targetHandle: JevEdgePort;
}

/** 画布拖完一条连线后交给编辑器的形状。 */
export interface JevConnectionInput {
  readonly source: string;
  readonly target: string;
  readonly targetHandle: JevEdgePort;
}

export interface JevGraph {
  readonly blocks: readonly JevBlock[];
  readonly edges: readonly JevEdge[];
}

/** 面板头部字段，和积木图一起编译进文档。 */
export interface JevMeta {
  readonly goal: string;
  readonly recognizers: readonly string[];
  readonly intervalMs: number;
  readonly confidence: number;
  readonly maxSteps: number;
}

export interface JevCompileResult {
  readonly automation: JevAutomation;
  /** 会写坏文档的硬问题：不自动保存、不能运行 */
  readonly issues: readonly string[];
  /** 只拦运行的问题（例如还没放动作）：文档仍可落盘 */
  readonly runIssues: readonly string[];
}

export interface ParsedJevAutomation {
  readonly meta: JevMeta;
  readonly graph: JevGraph;
}

export const EMPTY_JEV_GRAPH: JevGraph = { blocks: [], edges: [] };

export const DEFAULT_JEV_META: JevMeta = {
  goal: DEFAULT_JEV_AUTOMATION.goal,
  recognizers: DEFAULT_JEV_AUTOMATION.recognizers,
  intervalMs: DEFAULT_JEV_AUTOMATION.intervalMs,
  confidence: DEFAULT_JEV_AUTOMATION.confidence,
  maxSteps: DEFAULT_JEV_AUTOMATION.maxSteps,
};

const SWIPE_DIRECTIONS: readonly JevSwipeDirection[] = ['up', 'down', 'left', 'right'];

let idSeed = 0;

function newBlockId(prefix: string): string {
  idSeed += 1;
  return `${prefix}_${Date.now().toString(36)}${idSeed.toString(36)}`;
}

/** palette 添加积木时的默认值：能直接编译通过，玩家再按需改。 */
export function createJevBlock(preset: JevBlockPreset): JevBlock {
  switch (preset) {
    case 'choice-question':
      return {
        id: newBlockId('jq'),
        kind: 'question',
        mode: 'choice',
        instructions: '要做什么？',
        description: '',
        optionsKind: 'fixed',
        options: [
          { value: 'option-1', label: '选项 1' },
          { value: 'option-2', label: '选项 2' },
        ],
      };
    case 'noul-question':
      return {
        id: newBlockId('jq'),
        kind: 'question',
        mode: 'noul',
        instructions: '现在可以停下吗？',
        description: '',
        optionsKind: 'fixed',
        options: [],
      };
    case 'tap':
      return {
        id: newBlockId('ja'),
        kind: 'action',
        actionKind: 'tap',
        label: '点击',
        description: '',
        targetKind: 'fixed-point',
        targetLabel: '',
        x: 0.5,
        y: 0.5,
        directionKind: 'fixed',
        direction: 'up',
        fromKind: 'center',
        fromX: 0.5,
        fromY: 0.5,
        toKind: 'none',
        toX: 0.5,
        toY: 0.5,
        ms: 1000,
      };
    case 'swipe':
      return {
        id: newBlockId('ja'),
        kind: 'action',
        actionKind: 'swipe',
        label: '滑动',
        description: '',
        targetKind: 'fixed-point',
        targetLabel: '',
        x: 0.5,
        y: 0.5,
        directionKind: 'fixed',
        direction: 'up',
        fromKind: 'center',
        fromX: 0.5,
        fromY: 0.5,
        toKind: 'none',
        toX: 0.5,
        toY: 0.5,
        ms: 300,
      };
    case 'wait':
      return {
        id: newBlockId('ja'),
        kind: 'action',
        actionKind: 'wait',
        label: '等待',
        description: '',
        targetKind: 'fixed-point',
        targetLabel: '',
        x: 0.5,
        y: 0.5,
        directionKind: 'fixed',
        direction: 'up',
        fromKind: 'center',
        fromX: 0.5,
        fromY: 0.5,
        toKind: 'none',
        toX: 0.5,
        toY: 0.5,
        ms: 1000,
      };
    case 'stop':
      return { id: newBlockId('js'), kind: 'stop', threshold: 0.8, description: '' };
  }
}

function isQuestionBlock(block: JevBlock): block is JevQuestionBlock {
  return block.kind === 'question';
}

function isActionBlock(block: JevBlock): block is JevActionBlock {
  return block.kind === 'action';
}

function isStopBlock(block: JevBlock): block is JevStopBlock {
  return block.kind === 'stop';
}

function questionLabel(block: JevQuestionBlock): string {
  const text = block.instructions.trim();
  return text ? `问题「${text.slice(0, 12)}」` : `问题「${block.id}」`;
}

function actionLabel(block: JevActionBlock): string {
  return `动作「${block.label.trim() || block.id}」`;
}

function answerEdge(graph: JevGraph, target: string, port: JevEdgePort): JevEdge | undefined {
  return graph.edges.find(
    (edge) => edge.target === target && edge.targetHandle === port && edge.sourceHandle === 'answer',
  );
}

/** 目标/方向的答案绑定只在源积木是 choice 问题时成立。 */
function answerSource(
  graph: JevGraph,
  questions: ReadonlyMap<string, JevQuestionBlock>,
  target: string,
  port: JevEdgePort,
): JevEdge | undefined {
  const edge = answerEdge(graph, target, port);
  if (!edge) {
    return undefined;
  }
  const source = questions.get(edge.source);
  return source?.mode === 'choice' ? edge : undefined;
}

function validateMeta(meta: JevMeta, issues: string[]): void {
  if (!Number.isFinite(meta.intervalMs) || meta.intervalMs < 0) {
    issues.push('决策间隔必须是不小于 0 的毫秒数');
  }
  if (!Number.isFinite(meta.confidence) || meta.confidence < 0 || meta.confidence > 1) {
    issues.push('置信度必须在 0 到 1 之间');
  }
  if (!Number.isFinite(meta.maxSteps) || meta.maxSteps < 1) {
    issues.push('最大步数必须大于 0');
  }
}

function validateQuestion(block: JevQuestionBlock, issues: string[]): void {
  const label = questionLabel(block);
  if (!block.instructions.trim()) {
    issues.push(`${label}还没有写问法`);
  }
  if (block.mode !== 'choice') {
    return;
  }
  if (block.optionsKind === 'elements') {
    return;
  }
  if (block.options.length === 0) {
    issues.push(`${label}还没有选项`);
    return;
  }
  const seen = new Set<string>();
  block.options.forEach((option, index) => {
    if (!option.value.trim() || !option.label.trim()) {
      issues.push(`${label}的第 ${index + 1} 个选项不完整`);
    }
    if (seen.has(option.value)) {
      issues.push(`${label}的选项值重复：${option.value}`);
    }
    seen.add(option.value);
  });
}

function validateAction(
  block: JevActionBlock,
  graph: JevGraph,
  questions: ReadonlyMap<string, JevQuestionBlock>,
  issues: string[],
): void {
  const label = actionLabel(block);
  if (!block.label.trim()) {
    issues.push(`${label}还没有名字`);
  }
  if (block.actionKind === 'wait') {
    if (!Number.isFinite(block.ms) || block.ms <= 0) {
      issues.push(`${label}的等待时长要大于 0 毫秒`);
    }
    return;
  }
  if (block.actionKind === 'tap') {
    if (block.targetKind === 'fixed-label' && !block.targetLabel.trim()) {
      issues.push(`${label}还没有填点击的识别器名称`);
    }
    if (
      block.targetKind === 'fixed-point' &&
      (!Number.isFinite(block.x) ||
        !Number.isFinite(block.y) ||
        block.x < 0 ||
        block.x > 1 ||
        block.y < 0 ||
        block.y > 1)
    ) {
      issues.push(`${label}的点击坐标必须在 0 到 1 之间`);
    }
    if (block.targetKind === 'answer') {
      if (!answerEdge(graph, block.id, 'target')) {
        issues.push(`${label}的点击目标还没有连接问题`);
      } else if (!answerSource(graph, questions, block.id, 'target')) {
        issues.push(`${label}的点击目标只能连接选择题`);
      }
    }
    return;
  }
  if (!SWIPE_DIRECTIONS.includes(block.direction)) {
    issues.push(`${label}的滑动方向无效`);
  }
  if (block.directionKind === 'answer') {
    if (!answerEdge(graph, block.id, 'direction')) {
      issues.push(`${label}的滑动方向还没有连接问题`);
    } else if (!answerSource(graph, questions, block.id, 'direction')) {
      issues.push(`${label}的滑动方向只能连接选择题`);
    }
  }
  if (block.fromKind === 'answer') {
    if (!answerEdge(graph, block.id, 'from')) {
      issues.push(`${label}的滑动起点还没有连接问题`);
    } else if (!answerSource(graph, questions, block.id, 'from')) {
      issues.push(`${label}的滑动起点只能连接选择题`);
    }
  }
  if (
    block.fromKind === 'fixed-point' &&
    (!Number.isFinite(block.fromX) ||
      !Number.isFinite(block.fromY) ||
      block.fromX < 0 ||
      block.fromX > 1 ||
      block.fromY < 0 ||
      block.fromY > 1)
  ) {
    issues.push(`${label}的滑动起点坐标必须在 0 到 1 之间`);
  }
  if (block.toKind === 'answer') {
    if (!answerEdge(graph, block.id, 'to')) {
      issues.push(`${label}的滑动终点还没有连接问题`);
    } else if (!answerSource(graph, questions, block.id, 'to')) {
      issues.push(`${label}的滑动终点只能连接选择题`);
    }
  }
  if (
    block.toKind === 'fixed-point' &&
    (!Number.isFinite(block.toX) ||
      !Number.isFinite(block.toY) ||
      block.toX < 0 ||
      block.toX > 1 ||
      block.toY < 0 ||
      block.toY > 1)
  ) {
    issues.push(`${label}的滑动终点坐标必须在 0 到 1 之间`);
  }
}

function validateStop(
  graph: JevGraph,
  stopBlocks: readonly JevStopBlock[],
  questions: ReadonlyMap<string, JevQuestionBlock>,
  issues: string[],
  runIssues: string[],
): void {
  if (stopBlocks.length > 1) {
    issues.push('只能放一个停止积木');
  }
  for (const block of stopBlocks) {
    if (!Number.isFinite(block.threshold) || block.threshold < 0 || block.threshold > 1) {
      issues.push('停止阈值必须在 0 到 1 之间');
    }
    const edge = answerEdge(graph, block.id, 'stop');
    if (!edge) {
      issues.push('停止条件还没有连接「是/否」问题');
      continue;
    }
    const source = questions.get(edge.source);
    if (!source || source.mode !== 'noul') {
      issues.push('停止条件必须连接「是/否」问题');
    }
  }
  const connectedNoul = new Set(
    graph.edges.filter((edge) => edge.targetHandle === 'stop').map((edge) => edge.source),
  );
  for (const block of questions.values()) {
    if (block.mode === 'noul' && !connectedNoul.has(block.id)) {
      runIssues.push(`${questionLabel(block)}还没有连接到停止积木`);
    }
  }
}

function validateEdges(
  graph: JevGraph,
  blocks: ReadonlyMap<string, JevBlock>,
  issues: string[],
): void {
  const ports = new Map<string, number>();
  for (const edge of graph.edges) {
    const source = blocks.get(edge.source);
    const target = blocks.get(edge.target);
    if (!source) {
      issues.push(`连线 ${edge.source} → ${edge.target} 的起点积木不存在`);
    } else if (source.kind !== 'question') {
      issues.push(`连线 ${edge.source} → ${edge.target} 的起点必须是问题积木`);
    }
    if (!target) {
      issues.push(`连线 ${edge.source} → ${edge.target} 的目标积木不存在`);
    } else if (target.kind === 'question') {
      issues.push('问题积木没有输入端口');
    }
    const key = `${edge.target}:${edge.targetHandle}`;
    const count = (ports.get(key) ?? 0) + 1;
    ports.set(key, count);
    if (count > 1) {
      issues.push('同一个输入端口只能连接一个问题');
    }
  }
}

/** 积木图 → 引擎文档；`issues` 非空时不应保存/运行。 */
export function compileJevGraph(graph: JevGraph, meta: JevMeta): JevCompileResult {
  const issues: string[] = [];
  const runIssues: string[] = [];
  validateMeta(meta, issues);

  const blocks = new Map<string, JevBlock>();
  for (const block of graph.blocks) {
    if (blocks.has(block.id)) {
      issues.push(`积木 id 重复：${block.id}`);
      continue;
    }
    blocks.set(block.id, block);
  }

  const questions = new Map<string, JevQuestionBlock>();
  const actions: JevActionBlock[] = [];
  const stopBlocks: JevStopBlock[] = [];
  for (const block of blocks.values()) {
    if (isQuestionBlock(block)) {
      questions.set(block.id, block);
      validateQuestion(block, issues);
    } else if (isActionBlock(block)) {
      actions.push(block);
      validateAction(block, graph, questions, issues);
    } else if (isStopBlock(block)) {
      stopBlocks.push(block);
    }
  }

  validateEdges(graph, blocks, issues);
  validateStop(graph, stopBlocks, questions, issues, runIssues);

  if (actions.length === 0) {
    runIssues.push('至少需要一个动作积木');
  }
  const needsElements = [...questions.values()].some(
    (block) => block.mode === 'choice' && block.optionsKind === 'elements',
  );
  if (needsElements && uniqueStrings(meta.recognizers).length === 0) {
    runIssues.push('画面元素问题需要至少选择一个识别器');
  }

  const stop = toStop(graph, stopBlocks, questions);
  return {
    automation: {
      version: 1,
      goal: meta.goal.trim(),
      recognizers: uniqueStrings(meta.recognizers),
      intervalMs: normalizeNumber(meta.intervalMs, DEFAULT_JEV_AUTOMATION.intervalMs, 0, Number.MAX_SAFE_INTEGER),
      confidence: normalizeNumber(meta.confidence, DEFAULT_JEV_AUTOMATION.confidence, 0, 1),
      maxSteps: normalizeNumber(meta.maxSteps, DEFAULT_JEV_AUTOMATION.maxSteps, 1, Number.MAX_SAFE_INTEGER),
      actions: actions.map((block) => toAction(block, graph, questions)),
      questions: [...questions.values()].map(toQuestion),
      ...(stop ? { stop } : {}),
    },
    issues,
    runIssues,
  };
}

function normalizeNumber(value: number, fallback: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.round(value * 1000) / 1000));
}

function uniqueStrings(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (!trimmed || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

function toQuestion(block: JevQuestionBlock): JevQuestion {
  if (block.mode === 'noul') {
    return { id: block.id, type: 'noul', instructions: block.instructions.trim() };
  }
  const options =
    block.optionsKind === 'elements'
      ? ({ kind: 'elements' } as const)
      : {
          kind: 'fixed' as const,
          items: block.options.map((option) => ({
            value: option.value.trim(),
            label: option.label.trim() || option.value.trim(),
          })),
        };
  return { id: block.id, type: 'choice', instructions: block.instructions.trim(), options };
}

function toAction(
  block: JevActionBlock,
  graph: JevGraph,
  questions: ReadonlyMap<string, JevQuestionBlock>,
): JevAction {
  if (block.actionKind === 'wait') {
    return {
      id: block.id,
      label: block.label.trim() || '等待',
      kind: 'wait',
      ms: normalizeNumber(block.ms, 1000, 1, Number.MAX_SAFE_INTEGER),
    };
  }
  if (block.actionKind === 'swipe') {
    const answer = block.directionKind === 'answer' ? answerSource(graph, questions, block.id, 'direction') : undefined;
    const fromQuestion = block.fromKind === 'answer' ? answerSource(graph, questions, block.id, 'from') : undefined;
    const toQuestion = block.toKind === 'answer' ? answerSource(graph, questions, block.id, 'to') : undefined;
    return {
      id: block.id,
      label: block.label.trim() || '滑动',
      kind: 'swipe',
      direction: answer
        ? { kind: 'answer', questionId: answer.source }
        : { kind: 'fixed', value: block.direction },
      ...(fromQuestion
        ? { from: { kind: 'answer' as const, questionId: fromQuestion.source } }
        : block.fromKind === 'fixed-point'
          ? { from: { kind: 'fixed-point' as const, x: block.fromX, y: block.fromY } }
          : {}),
      ...(toQuestion
        ? { to: { kind: 'answer' as const, questionId: toQuestion.source } }
        : block.toKind === 'fixed-point'
          ? { to: { kind: 'fixed-point' as const, x: block.toX, y: block.toY } }
          : {}),
    };
  }
  return {
    id: block.id,
    label: block.label.trim() || '点击',
    kind: 'tap',
    target: toTapTarget(block, graph, questions),
  };
}

function toTapTarget(
  block: JevActionBlock,
  graph: JevGraph,
  questions: ReadonlyMap<string, JevQuestionBlock>,
): JevTargetRef {
  if (block.targetKind === 'fixed-label') {
    return { kind: 'fixed-label', label: block.targetLabel.trim() };
  }
  if (block.targetKind === 'fixed-point') {
    return { kind: 'fixed-point', x: block.x, y: block.y };
  }
  const edge = answerSource(graph, questions, block.id, 'target');
  return edge
    ? { kind: 'answer', questionId: edge.source }
    : { kind: 'fixed-point', x: block.x, y: block.y };
}

function toStop(
  graph: JevGraph,
  stopBlocks: readonly JevStopBlock[],
  questions: ReadonlyMap<string, JevQuestionBlock>,
): JevAutomation['stop'] {
  for (const block of stopBlocks) {
    const edge = answerEdge(graph, block.id, 'stop');
    const source = edge ? questions.get(edge.source) : undefined;
    if (edge && source?.mode === 'noul') {
      return {
        questionId: edge.source,
        threshold: normalizeNumber(block.threshold, 0.8, 0, 1),
      };
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// 反编译：jev.json → 积木图（坏字段一律降级，不让画布挂掉）
// ---------------------------------------------------------------------------

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function parseMeta(record: Record<string, unknown> | null): JevMeta {
  if (!record) {
    return DEFAULT_JEV_META;
  }
  return {
    goal: asString(record.goal),
    recognizers: uniqueStrings(asStringArray(record.recognizers)),
    intervalMs: asFiniteNumber(record.intervalMs) ?? DEFAULT_JEV_META.intervalMs,
    confidence: asFiniteNumber(record.confidence) ?? DEFAULT_JEV_META.confidence,
    maxSteps: asFiniteNumber(record.maxSteps) ?? DEFAULT_JEV_META.maxSteps,
  };
}

function parseQuestion(value: unknown): JevQuestionBlock | null {
  const record = asRecord(value);
  if (!record) {
    return null;
  }
  const id = asString(record.id);
  if (!id) {
    return null;
  }
  const instructions = asString(record.instructions);
  if (record.type === 'noul') {
    return {
      id,
      kind: 'question',
      mode: 'noul',
      instructions,
      description: asString(record.description),
      optionsKind: 'fixed',
      options: [],
    };
  }
  if (record.type !== 'choice') {
    return null;
  }
  const optionsRecord = asRecord(record.options);
  if (optionsRecord?.kind === 'elements') {
    return {
      id,
      kind: 'question',
      mode: 'choice',
      instructions,
      description: asString(record.description),
      optionsKind: 'elements',
      options: [],
    };
  }
  const items = Array.isArray(optionsRecord?.items) ? optionsRecord.items : [];
  const options: JevChoiceOption[] = [];
  for (const item of items) {
    const itemRecord = asRecord(item);
    if (!itemRecord) {
      continue;
    }
    const optionValue = asString(itemRecord.value);
    const optionLabel = asString(itemRecord.label) || optionValue;
    if (optionValue) {
      options.push({ value: optionValue, label: optionLabel });
    }
  }
  return {
    id,
    kind: 'question',
    mode: 'choice',
    instructions,
    description: asString(record.description),
    optionsKind: 'fixed',
    options,
  };
}

interface ParsedAction {
  readonly block: JevActionBlock;
  readonly targetQuestionId: string | null;
  readonly directionQuestionId: string | null;
  readonly fromQuestionId: string | null;
  readonly toQuestionId: string | null;
}

function parseTargetKind(value: unknown): { kind: JevTargetKind; label: string; x: number; y: number; questionId: string | null } {
  const record = asRecord(value);
  const kind = asString(record?.kind);
  if (kind === 'fixed-label') {
    return { kind: 'fixed-label', label: asString(record?.label), x: 0.5, y: 0.5, questionId: null };
  }
  if (kind === 'answer') {
    const questionId = asString(record?.questionId);
    return { kind: 'answer', label: '', x: 0.5, y: 0.5, questionId: questionId || null };
  }
  return {
    kind: 'fixed-point',
    label: '',
    x: asFiniteNumber(record?.x) ?? 0.5,
    y: asFiniteNumber(record?.y) ?? 0.5,
    questionId: null,
  };
}

function parseAction(value: unknown): ParsedAction | null {
  const record = asRecord(value);
  if (!record) {
    return null;
  }
  const id = asString(record.id);
  if (!id) {
    return null;
  }
  const label = asString(record.label);
  const description = asString(record.description);
  const kind = asString(record.kind);
  const base = {
    id,
    kind: 'action' as const,
    label,
    description,
    targetKind: 'fixed-point' as const,
    targetLabel: '',
    x: 0.5,
    y: 0.5,
    directionKind: 'fixed' as const,
    direction: 'up' as const,
    fromKind: 'center' as const,
    fromX: 0.5,
    fromY: 0.5,
    toKind: 'none' as const,
    toX: 0.5,
    toY: 0.5,
    ms: 1000,
  };
  if (kind === 'wait') {
    return {
      block: { ...base, actionKind: 'wait', ms: asFiniteNumber(record.ms) ?? 1000 },
      targetQuestionId: null,
      directionQuestionId: null,
      fromQuestionId: null,
      toQuestionId: null,
    };
  }
  if (kind === 'swipe') {
    const directionRecord = asRecord(record.direction);
    const directionValue = asString(directionRecord?.value);
    const direction: JevSwipeDirection = SWIPE_DIRECTIONS.includes(directionValue as JevSwipeDirection)
      ? (directionValue as JevSwipeDirection)
      : 'up';
    const isAnswer = directionRecord?.kind === 'answer';
    const questionId = isAnswer ? asString(directionRecord?.questionId) : '';
    const fromRecord = asRecord(record.from);
    const fromKindRaw = asString(fromRecord?.kind);
    const fromQuestionId = fromKindRaw === 'answer' ? asString(fromRecord?.questionId) : '';
    const toRecord = asRecord(record.to);
    const toKindRaw = asString(toRecord?.kind);
    const toQuestionId = toKindRaw === 'answer' ? asString(toRecord?.questionId) : '';
    return {
      block: {
        ...base,
        actionKind: 'swipe',
        directionKind: isAnswer && questionId ? 'answer' : 'fixed',
        direction,
        fromKind:
          fromKindRaw === 'answer' && fromQuestionId
            ? 'answer'
            : fromKindRaw === 'fixed-point'
              ? 'fixed-point'
              : 'center',
        fromX: asFiniteNumber(fromRecord?.x) ?? 0.5,
        fromY: asFiniteNumber(fromRecord?.y) ?? 0.5,
        toKind:
          toKindRaw === 'answer' && toQuestionId
            ? 'answer'
            : toKindRaw === 'fixed-point'
              ? 'fixed-point'
              : 'none',
        toX: asFiniteNumber(toRecord?.x) ?? 0.5,
        toY: asFiniteNumber(toRecord?.y) ?? 0.5,
      },
      targetQuestionId: null,
      directionQuestionId: isAnswer && questionId ? questionId : null,
      fromQuestionId: fromKindRaw === 'answer' && fromQuestionId ? fromQuestionId : null,
      toQuestionId: toKindRaw === 'answer' && toQuestionId ? toQuestionId : null,
    };
  }
  if (kind === 'tap') {
    const target = parseTargetKind(record.target);
    return {
      block: {
        ...base,
        actionKind: 'tap',
        targetKind: target.kind,
        targetLabel: target.label,
        x: target.x,
        y: target.y,
      },
      targetQuestionId: target.kind === 'answer' ? target.questionId : null,
      directionQuestionId: null,
      fromQuestionId: null,
      toQuestionId: null,
    };
  }
  return null;
}

/** 引擎文档 → 积木图；`automation` 非法/为空时返回默认头部 + 空图。 */
export function parseJevAutomation(raw: unknown): ParsedJevAutomation {
  const record = asRecord(raw);
  if (!record) {
    return { meta: DEFAULT_JEV_META, graph: EMPTY_JEV_GRAPH };
  }
  const meta = parseMeta(record);
  const blocks: JevBlock[] = [];
  const edges: JevEdge[] = [];
  const seen = new Set<string>();

  const questions = Array.isArray(record.questions) ? record.questions : [];
  for (const item of questions) {
    const block = parseQuestion(item);
    if (!block || seen.has(block.id)) {
      continue;
    }
    seen.add(block.id);
    blocks.push(block);
  }

  const actions = Array.isArray(record.actions) ? record.actions : [];
  for (const item of actions) {
    const parsed = parseAction(item);
    if (!parsed || seen.has(parsed.block.id)) {
      continue;
    }
    seen.add(parsed.block.id);
    blocks.push(parsed.block);
    if (parsed.targetQuestionId) {
      edges.push(makeEdge(parsed.targetQuestionId, parsed.block.id, 'target'));
    }
    if (parsed.directionQuestionId) {
      edges.push(makeEdge(parsed.directionQuestionId, parsed.block.id, 'direction'));
    }
    if (parsed.fromQuestionId) {
      edges.push(makeEdge(parsed.fromQuestionId, parsed.block.id, 'from'));
    }
    if (parsed.toQuestionId) {
      edges.push(makeEdge(parsed.toQuestionId, parsed.block.id, 'to'));
    }
  }

  const stopRecord = asRecord(record.stop);
  const stopQuestionId = asString(stopRecord?.questionId);
  if (stopRecord && stopQuestionId) {
    const block: JevStopBlock = {
      id: newBlockId('js'),
      kind: 'stop',
      threshold: asFiniteNumber(stopRecord.threshold) ?? 0.8,
      description: asString(stopRecord.description),
    };
    seen.add(block.id);
    blocks.push(block);
    edges.push(makeEdge(stopQuestionId, block.id, 'stop'));
  }

  return { meta, graph: { blocks, edges } };
}

function makeEdge(source: string, target: string, targetHandle: JevEdgePort): JevEdge {
  return {
    id: `edge_${source}_${target}_${targetHandle}`,
    source,
    target,
    sourceHandle: 'answer',
    targetHandle,
  };
}
