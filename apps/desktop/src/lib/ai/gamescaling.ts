/**
 * GameScaling 游戏操作模型的纯逻辑（无 I/O，可单测）：
 *   - system prompt 拼装（游戏规则 + 键位 + 输出格式）；
 *   - GameScaling 词表 token ↔ 键盘映射键位 的双向转换；
 *   - `<|action_start|>…<|action_end|>` 动作串解析；
 *   - 6 组键位 → `keyboard_control` 的 down/up 事件序列。
 *
 * 模型输出的是「键鼠动作」，Android 侧靠既有键盘映射把键转成触屏；
 * 因此这里只向模型声明**已映射的键**，并把它的词表 token 还原成档案里的键位。
 */
import { isMovementKey, normalizeMappingKey } from '@/lib/input/keyboard-mapping-keys';
import type { KeyBinding } from '@/stores/gameProfile.store';

export const ACTION_START = '<|action_start|>';
export const ACTION_END = '<|action_end|>';

export interface ParsedAction {
  readonly parsed: boolean;
  /** 相对位移 X Y + 滚轮 Z（Android 侧暂不执行鼠标） */
  readonly mouse: readonly [number, number, number] | null;
  /** 6 组、每组 ≤4 个键（原始 token，已按模型词表保留） */
  readonly steps: string[][];
}

export interface KeyboardEventStep {
  readonly atMs: number;
  readonly phase: 'down' | 'up';
  readonly key: string;
}

const DIGIT_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const FKEY_WORDS = ['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve'];

/** 模型词表里可落到「单字符 / 命名键」的 token（其余如 LB/RB/Enter/Back 无法映射到触屏）。 */
const TOKEN_TO_KEY: Readonly<Record<string, string>> = {
  Space: ' ',
  Shift: 'shift',
  Ctrl: 'control',
  Control: 'control',
  Alt: 'alt',
  Tab: 'tab',
  Up: 'arrowup',
  Down: 'arrowdown',
  Left: 'arrowleft',
  Right: 'arrowright',
  Minus: '-',
  Equal: '=',
  Period: '.',
  Slash: '/',
  Quote: "'",
};

/** 模型 token → 键盘映射键位（无法映射返回 null）。 */
export function actionKeyToMappingKey(token: string): string | null {
  const t = token.trim();
  if (!t) return null;
  if (/^[a-z]$/i.test(t)) return t.toLowerCase();
  if (/^[0-9]$/.test(t)) return t;
  const lower = t.toLowerCase();
  if (DIGIT_WORDS.includes(t)) return String(DIGIT_WORDS.indexOf(t));
  if (FKEY_WORDS.includes(t)) return `f${FKEY_WORDS.indexOf(t) + 1}`;
  if (/^f(?:[1-9]|1[0-2])$/.test(lower)) return lower;
  return TOKEN_TO_KEY[t] ?? null;
}

/** 键盘映射键位 → 模型 token（用于在 prompt 里声明键位规则）。 */
export function mappingKeyToActionToken(key: string): string {
  if (key === ' ') return 'Space';
  const k = key.trim();
  const lower = k.toLowerCase();
  if (/^[0-9]$/.test(k)) return DIGIT_WORDS[Number(k)] ?? k;
  if (/^f(?:[1-9]|1[0-2])$/.test(lower)) return FKEY_WORDS[Number(lower.slice(1)) - 1] ?? k;
  if (lower === 'shift') return 'Shift';
  if (lower === 'control' || lower === 'ctrl') return 'Ctrl';
  if (lower === 'alt') return 'Alt';
  if (lower === 'tab') return 'Tab';
  if (k === '-') return 'Minus';
  if (k === '=') return 'Equal';
  if (k === '.') return 'Period';
  if (k === '/') return 'Slash';
  if (k === "'") return 'Quote';
  if (/^[a-z]$/i.test(k)) return k.toUpperCase();
  return k;
}

/** 常见的模型键位 token（训练词表里模型实际会输出的键）。 */
export const MODEL_KEY_OPTIONS = [
  'LB',
  'RB',
  'MB',
  'Space',
  'Shift',
  'Ctrl',
  'Tab',
  'one',
  'two',
  'three',
  'M',
  'B',
] as const;

/** 从当前游戏档案生成键位段（移动 W/A/S/D 固定 + 每个动作键 + 鼠标行）。 */
export function buildKeyBindings(buttons: readonly KeyBinding[]): string {
  const lines = [
    'W -> Move forward (push the virtual joystick up)',
    'A -> Move left',
    'S -> Move backward',
    'D -> Move right',
  ];
  for (const binding of buttons) {
    if (isMovementKey(binding.key)) continue;
    // 优先用「模型键」：模型输出的是训练词表 token（LB/RB…），不是自定义按键名。
    const token = binding.modelKey?.trim() || mappingKeyToActionToken(binding.key);
    const label = binding.label.trim() || token;
    lines.push(`${token} -> ${label}`);
  }
  lines.push('Mouse X Y -> aim / rotate the camera (X>0 right, Y>0 down)');
  return lines.map((line) => `- ${line}`).join('\n');
}

/** 拼完整 system prompt（与 GameScaling 训练格式一致，见 docs/API.md §3）。 */
export function buildSystemPrompt(gameName: string, gameRules: string, keyBindings: string): string {
  const name = gameName.trim() || 'the game';
  const rules = gameRules.trim();
  return [
    `You are a gaming expert, and you are currently playing ${name}. You are proficient in keyboard and mouse operations. You understand game mechanics and combat pacing, can quickly extract key information from the current screen, and can think and make precise decisions at critical moments. Based on the current screen, plan the next 200ms of actions, consisting of 6 steps spaced 33ms apart. Each step lasts 33ms, until the next step begins. If the current situation continues the previous strategy, output the action directly. Think only when the situation changes significantly, the previous analysis is no longer valid, or a new objective appears.`,
    '**Game Rules**',
    rules,
    `**Common Keys in ${name}**`,
    keyBindings,
    '**Output Format**',
    '**Action only (usual)**',
    '<think></think><|action_start|>X Y Z ; k1 k2 k3 ; k4 k5 ; k6 ; k7 ; k8 ; k9 k10<|action_end|>',
    '**Thinking + action (when necessary)**',
    '<think>reasoning</think><|action_start|>X Y Z ; k1 k2 k3 ; k4 k5 ; k6 ; k7 ; k8 ; k9 k10<|action_end|>',
    '**Explanation**',
    '1. **Mouse Movement**: First, specify the relative displacement X, Y (X>0 means move right, Y>0 means move down) and scroll amount Z (Z>0 means scroll up).',
    '2. **Key Sequence**: Then list 6 groups of keys; within each group, keys are separated by spaces, and groups are separated by semicolons.',
    '- Each group can contain up to 4 keys.',
    '- If a group has no keys, leave it empty but keep the `;`.',
    '3. Only output a plain string that conforms to the above format — no line breaks and no quotation marks.',
    '**Key Naming Rules**',
    '- Number keys `0-9`: use lowercase English words, e.g., `zero` for `0`, `one` for `1`, ... `nine` for `9`.',
    '- Function keys `F1-F12`: use capitalized English words, e.g., `One` represents `F1`, `Two` represents `F2`, and so on.',
    '- Mouse buttons: use `LB`, `RB`, `MB` for the left, right, and middle mouse button.',
    '- Letters: use the uppercase letter, e.g., `A`, `D`, `W`, `S`.',
    '- Arrow keys: use `Up`, `Down`, `Left`, `Right`.',
    '- Modifier/special keys: `Shift`, `Ctrl`, `Alt`, `Tab`, `Caps`, `Esc`, `Space`, `Enter`, `Back` (backspace), `Delete`, `Insert`, `Home`, `End`, `Pause`.',
  ].join('\n');
}

/** 解析动作串；结束标签被 stop 剥掉时自动补回，只取最后一个 action 块。 */
export function parseAction(content: string): ParsedAction {
  const text = content || '';
  const startIndex = text.lastIndexOf(ACTION_START);
  if (startIndex < 0) {
    return { parsed: false, mouse: null, steps: [] };
  }
  const afterStart = text.slice(startIndex + ACTION_START.length);
  const endIndex = afterStart.indexOf(ACTION_END);
  const body = endIndex < 0 ? afterStart : afterStart.slice(0, endIndex);
  const parts = body.split(';').map((part) => part.trim());
  const mouseTokens = (parts[0] ?? '').split(/\s+/).filter(Boolean);
  let mouse: readonly [number, number, number] | null = null;
  if (mouseTokens.length >= 3) {
    const [mx, my, mz] = mouseTokens.slice(0, 3).map(Number);
    if (
      mx !== undefined &&
      my !== undefined &&
      mz !== undefined &&
      Number.isFinite(mx) &&
      Number.isFinite(my) &&
      Number.isFinite(mz)
    ) {
      mouse = [mx, my, mz];
    }
  }
  const steps = parts.slice(1, 7).map((group) => (group ?? '').split(/\s+/).filter(Boolean));
  while (steps.length < 6) steps.push([]);
  return { parsed: true, mouse, steps: steps.slice(0, 6) };
}

/** 规范化动作文本（写进历史 assistant），解析失败时用空操作。 */
export function normalizeActionText(mouse: readonly number[] | null, steps: readonly (readonly string[])[]): string {
  const mouseText = mouse && mouse.length >= 3 ? mouse.slice(0, 3).join(' ') : '0 0 0';
  const groups = steps.slice(0, 6).map((group) => group.join(' '));
  while (groups.length < 6) groups.push('');
  return `${ACTION_START}${mouseText} ; ${groups.join(' ; ')}${ACTION_END}`;
}

/**
 * 6 组键位 → `keyboard_control` 的 down/up 事件序列。
 *
 * token 先按按键的「模型键」翻译（LB/RB/MB… → 实际按键），再回退到词表映射；
 * 只保留「移动键」与「已映射的动作键」，未映射 token 直接丢弃。同一组内去重；相邻组相同的键保持按下。
 *
 * `holdMs` 是第 6 组之后的额外保持时间（0 = 动作只持续 6×33ms）。模型的动作是
 * 「持续 200ms」，默认不额外保持；需要「思考期间保持上一动作」时再传 >0。
 */
export function stepsToEvents(
  steps: readonly (readonly string[])[],
  buttons: readonly KeyBinding[],
  holdMs = 0,
): KeyboardEventStep[] {
  const mapped = new Set(
    buttons.map((binding) => normalizeMappingKey(binding.key)).filter((key): key is string => key !== null),
  );
  // 模型键位 → 实际按键（执行层翻译；模型只需要输出它训练过的 LB/RB/…）。
  const modelKeyMap = new Map<string, string>();
  for (const binding of buttons) {
    const token = binding.modelKey?.trim();
    if (!token) continue;
    const normalized = normalizeMappingKey(binding.key);
    if (normalized !== null) modelKeyMap.set(token, normalized);
  }
  const translate = (token: string): string | null => {
    const direct = modelKeyMap.get(token.trim());
    if (direct) return direct;
    const key = actionKeyToMappingKey(token);
    if (key === null) return null;
    if (isMovementKey(key)) return key;
    const normalized = normalizeMappingKey(key);
    return normalized !== null && mapped.has(normalized) ? normalized : null;
  };
  const groups = steps.slice(0, 6).map((group) => {
    const out: string[] = [];
    for (const token of group) {
      const key = translate(token);
      if (key && !out.includes(key)) out.push(key);
    }
    return out;
  });
  while (groups.length < 6) groups.push([]);

  const events: KeyboardEventStep[] = [];
  const pressed = new Set<string>();
  const STEP_MS = 33;
  const down = (keys: readonly string[], atMs: number): void => {
    for (const key of keys) {
      if (!pressed.has(key)) {
        pressed.add(key);
        events.push({ atMs, phase: 'down', key });
      }
    }
  };
  const up = (keys: readonly string[], atMs: number): void => {
    for (const key of keys) {
      if (pressed.has(key)) {
        pressed.delete(key);
        events.push({ atMs, phase: 'up', key });
      }
    }
  };
  down(groups[0] ?? [], 0);
  for (let index = 1; index < 6; index += 1) {
    const previous = new Set(groups[index - 1] ?? []);
    const current = new Set(groups[index] ?? []);
    down([...current].filter((key) => !previous.has(key)), index * STEP_MS);
    up([...previous].filter((key) => !current.has(key)), index * STEP_MS);
  }
  up([...pressed], 6 * STEP_MS + Math.max(0, holdMs));
  return events;
}
