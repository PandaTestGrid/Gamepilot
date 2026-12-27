/** Device control command lines. Parse only; capability dispatch and device writes belong to the caller. */
import { AI_INK_COLOR_NAMES, type AiInkInstruction } from '@/lib/voice/ai-ink';

export type ScreenAction =
  | { readonly kind: 'tool'; readonly tool: string; readonly argsJson: string; readonly raw: string; readonly verb: string }
  | { readonly kind: 'say' | 'done' | 'noop' | 'escalate'; readonly text: string; readonly raw: string }
  | { readonly kind: 'wait'; readonly ms: number; readonly raw: string }
  | { readonly kind: 'ink'; readonly instruction: AiInkInstruction; readonly raw: string };

const MAX_LINE = 16_384;
const STRING_VERBS = new Set(['say', 'reply', 'answer', 'popup', 'speak', 'type', 'open_app', 'open_url', 'done', 'escalate', 'plan']);
// A closing quote followed by another command verb means the model packed several commands
// into one line; a quoted phrase inside the spoken text is fine and stays literal.
const NEXT_COMMAND = /^\s+(?:say|reply|answer|popup|speak|type|open_app|open_url|done|escalate|plan|noop|press|hotkey|move|click|double_click|right_click|drag|scroll|mouse_down|mouse_up|wait|pen|draw|line|polyline|curve|marker|highlight|circle|ellipse|label|annotate|clear|clear_ink|clear_overlay|clear_draw)\b/i;
const NUMERIC_VERBS = new Set(['move', 'click', 'double_click', 'right_click', 'drag', 'scroll', 'mouse_down', 'mouse_up', 'wait']);
const INK_VERBS: Readonly<Record<string, 'pen' | 'marker' | 'circle' | 'ellipse' | 'label' | 'clear'>> = {
  pen: 'pen', draw: 'pen', line: 'pen', polyline: 'pen', curve: 'pen',
  marker: 'marker', highlight: 'marker',
  circle: 'circle', ellipse: 'ellipse',
  label: 'label', annotate: 'label',
  clear: 'clear', clear_ink: 'clear', clear_overlay: 'clear', clear_draw: 'clear',
};

function stripComment(line: string): string {
  let quote = '';
  let escaped = false;
  for (let index = 0; index < line.length; index++) {
    const char = line[index]!;
    if (escaped) { escaped = false; continue; }
    if (char === '\\' && quote) { escaped = true; continue; }
    if (quote) { if (char === quote) quote = ''; }
    else if (char === '"' || char === "'") quote = char;
    else if (char === '#' && (index === 0 || /\s/.test(line[index - 1]!))) return line.slice(0, index).trimEnd();
  }
  return line;
}

function clean(raw: string): string {
  if (raw.length > MAX_LINE || /[\r\n\0]/.test(raw)) throw new Error('动作必须是有界的单行命令');
  let line = raw.trim().replace(/^\[\d{4}-\d{2}-\d{2}[T ][^\]]+\]\s*/, '').replace(/[“”„]/g, '"').replace(/[‘’]/g, "'");
  if (!line || line.startsWith('#') || /^```(?:\w+)?$/.test(line)) return '';
  line = line.replace(/^(?:[-*•>]\s+|\d+[.)]\s+)/, '').trim();
  line = stripComment(line).trim();
  if (line.startsWith('`')) line = line.replace(/^`+/, '').replace(/`+$/, '').trim();
  return line;
}

function stringBody(body: string, allowEmpty = false): string {
  const value = body.trim();
  let text = value;
  if (value.startsWith('"') || value.startsWith("'")) {
    const quote = value[0]!;
    if (value.length < 2 || value.at(-1) !== quote) throw new Error('文本引号未闭合');
    let output = '';
    let escaped = false;
    const inner = value.slice(1, -1);
    for (let index = 0; index < inner.length; index++) {
      const char = inner[index]!;
      if (escaped) {
        const escape = ({ n: '\n', t: '\t', r: '\r' } as Readonly<Record<string, string>>)[char];
        output += escape ?? (char === quote || char === '\\' ? char : `\\${char}`);
        escaped = false;
      } else if (char === '\\') escaped = true;
      else if (char === quote) {
        if (NEXT_COMMAND.test(inner.slice(index + 1))) throw new Error('文本包含未转义的引号或多条命令');
        output += char;
      } else output += char;
    }
    if (escaped) throw new Error('文本转义不完整');
    text = output;
  }
  if (!allowEmpty && !text.trim()) throw new Error('文本参数不能为空');
  if (text.includes('\0') || text.length > 8000) throw new Error('文本参数无效或过长');
  return text;
}

function number(raw: string): number {
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw)) throw new Error('数值参数无效');
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new Error('数值必须有限');
  return value;
}

function xy(rawX: string, rawY: string): { x: number; y: number } {
  let x = number(rawX); let y = number(rawY);
  // Match Use unambiguous fractional-pair compatibility, not integer 1 == 1000.
  const fraction = rawX.includes('.') && rawY.includes('.') && x >= 0 && x <= 1 && y >= 0 && y <= 1;
  if (fraction) { x *= 1000; y *= 1000; }
  if (x < 0 || x > 1000 || y < 0 || y > 1000) throw new Error('坐标必须在 0..1000 范围内');
  return { x: x / 1000, y: y / 1000 };
}

function tool(verb: string, name: string, args: Readonly<Record<string, unknown>>, raw: string): ScreenAction {
  return { kind: 'tool', verb, tool: name, argsJson: JSON.stringify(args), raw };
}

function inkCoord(raw: string, label: string): number {
  const value = number(raw);
  if (value >= 0 && value <= 1 && raw.includes('.')) return value;
  if (value < 0 || value > 1000) throw new Error(`${label} 必须在 0..1000 范围内`);
  return value / 1000;
}

function inkColor(raw: string): string {
  const value = raw.trim().toLowerCase();
  if (AI_INK_COLOR_NAMES.includes(value) || /^#[0-9a-f]{6}$/i.test(value)) return value;
  throw new Error(`未知标注颜色：${raw}`);
}

function inkTtl(raw: string): number {
  const value = number(raw);
  if (!Number.isFinite(value) || value < 0 || value > 60_000) throw new Error('ttl 必须是 0..60000 毫秒');
  return value;
}

function inkWidth(raw: string): number {
  const value = number(raw);
  if (!Number.isFinite(value) || value < 1 || value > 40) throw new Error('width 必须在 1..40 之间');
  return value;
}

/** Split `key=value` tokens from numeric tokens for overlay commands. */
function inkTokens(body: string): { readonly numbers: string[]; readonly options: Readonly<Record<string, string>> } {
  const numbers: string[] = [];
  const options: Record<string, string> = {};
  for (const token of body.replace(/[()[\]]/g, ' ').split(/[\s,，]+/).filter(Boolean)) {
    const equals = token.indexOf('=');
    if (equals < 0) {
      numbers.push(token);
      continue;
    }
    const key = token.slice(0, equals).trim().toLowerCase();
    const value = token.slice(equals + 1).trim();
    if (!key || !value) throw new Error('标注选项格式无效');
    if (key in options) throw new Error(`重复的标注选项：${key}`);
    options[key] = value;
  }
  return { numbers, options };
}

function applyInkOptions(
  instruction: { color?: string; width?: number; ttlMs?: number },
  options: Readonly<Record<string, string>>,
  allowed: readonly string[],
): void {
  for (const key of Object.keys(options)) {
    if (!allowed.includes(key)) throw new Error(`不支持的标注选项：${key}`);
  }
  if (options.color !== undefined) instruction.color = inkColor(options.color);
  if (options.width !== undefined) instruction.width = inkWidth(options.width);
  if (options.ttl !== undefined) instruction.ttlMs = inkTtl(options.ttl);
  if (options.ttl_ms !== undefined) instruction.ttlMs = inkTtl(options.ttl_ms);
}

function parseInkLine(shape: 'pen' | 'marker' | 'circle' | 'ellipse' | 'label' | 'clear', body: string, raw: string): ScreenAction {
  if (shape === 'clear') {
    if (body.trim()) throw new Error('clear 不接受参数');
    return { kind: 'ink', instruction: { shape: 'clear' }, raw };
  }
  if (shape === 'label') {
    const match = /^(\S+)\s+(\S+)\s+("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')\s*(.*)$/.exec(body.trim());
    if (!match) throw new Error('label 格式：label X Y "文字" [color=...] [bg=on|off] [ttl=MS]');
    const x = inkCoord(match[1]!, 'x');
    const y = inkCoord(match[2]!, 'y');
    const text = stringBody(match[3]!, false);
    if (text.length > 80) throw new Error('label 文字最多 80 字');
    const rest = inkTokens(match[4] ?? '');
    if (rest.numbers.length) throw new Error('label 文字后面的参数必须为 key=value');
    for (const key of Object.keys(rest.options)) {
      if (!['color', 'bg', 'ttl', 'ttl_ms'].includes(key)) throw new Error(`不支持的标注选项：${key}`);
    }
    let bg: boolean | undefined;
    if (rest.options.bg !== undefined) {
      const value = rest.options.bg.toLowerCase();
      if (!['on', 'off', 'true', 'false', '1', '0'].includes(value)) throw new Error('bg 必须是 on/off');
      bg = value === 'on' || value === 'true' || value === '1';
    }
    const instruction: AiInkInstruction = { shape: 'label', x, y, text, ...(bg !== undefined ? { bg } : {}) };
    applyInkOptions(instruction, rest.options, ['color', 'bg', 'ttl', 'ttl_ms']);
    return { kind: 'ink', instruction, raw };
  }
  const { numbers, options } = inkTokens(body);
  const allowed = shape === 'circle' || shape === 'ellipse'
    ? ['color', 'width', 'ttl', 'ttl_ms', 'angle']
    : ['color', 'width', 'ttl', 'ttl_ms'];
  if (shape === 'pen' || shape === 'marker') {
    if (numbers.length < 2 || numbers.length % 2 !== 0) throw new Error(`${shape} 需要成对的 X Y 坐标`);
    if (numbers.length > 160) throw new Error(`${shape} 坐标点过多`);
    const points: [number, number][] = [];
    for (let index = 0; index < numbers.length; index += 2) {
      points.push([inkCoord(numbers[index]!, 'x'), inkCoord(numbers[index + 1]!, 'y')]);
    }
    const instruction: AiInkInstruction = { shape, points };
    applyInkOptions(instruction, options, allowed);
    return { kind: 'ink', instruction, raw };
  }
  const expected = shape === 'circle' ? 3 : 4;
  if (numbers.length < expected || numbers.length > expected + (shape === 'ellipse' ? 1 : 0)) {
    throw new Error(shape === 'circle' ? 'circle 格式：circle CX CY R' : 'ellipse 格式：ellipse CX CY RX RY [ANGLE]');
  }
  const instruction: AiInkInstruction = shape === 'circle'
    ? { shape, cx: inkCoord(numbers[0]!, 'cx'), cy: inkCoord(numbers[1]!, 'cy'), r: inkCoord(numbers[2]!, 'r') }
    : { shape, cx: inkCoord(numbers[0]!, 'cx'), cy: inkCoord(numbers[1]!, 'cy'), rx: inkCoord(numbers[2]!, 'rx'), ry: inkCoord(numbers[3]!, 'ry') };
  if (shape === 'ellipse') {
    const angleRaw = options.angle ?? numbers[4];
    if (angleRaw !== undefined) {
      const angle = number(angleRaw);
      if (!Number.isFinite(angle) || Math.abs(angle) > 360) throw new Error('angle 必须在 -360 到 360 度之间');
      (instruction as { angle?: number }).angle = angle;
    }
  }
  applyInkOptions(instruction, options, allowed);
  return { kind: 'ink', instruction, raw };
}

/** Empty/comment/fence lines are null. Malformed or unsupported lines throw rather than being silently skipped. */
export function parseScreenActionLine(raw: string): ScreenAction | null {
  const line = clean(raw);
  if (!line) return null;
  const match = /^([a-z_]+)(?:\s+(.*))?$/i.exec(line);
  if (!match) throw new Error('不支持的 动作格式');
  const verb = match[1]!.toLowerCase();
  const body = match[2] ?? '';
  const inkShape = INK_VERBS[verb];
  if (inkShape) return parseInkLine(inkShape, body, line);
  if (STRING_VERBS.has(verb)) {
    const empty = verb === 'done' || verb === 'escalate' || verb === 'plan';
    const text = stringBody(body, empty);
    if (['say', 'reply', 'answer', 'popup', 'speak'].includes(verb)) return { kind: 'say', text, raw: line };
    if (verb === 'done') return { kind: 'done', text, raw: line };
    if (verb === 'escalate' || verb === 'plan') return { kind: 'escalate', text: text || '交给慢脑规划', raw: line };
    if (verb === 'type') return tool(verb, 'type_text', { text }, line);
    if (verb === 'open_app') return tool(verb, 'open_app', { app: text }, line);
    let url: URL;
    try { url = new URL(text); } catch (error) { throw new Error('open_url 需要完整 HTTP(S) 地址', { cause: error }); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('open_url 只允许无凭据 HTTP(S) 地址');
    return tool(verb, 'open_url', { url: text }, line);
  }
  if (verb === 'noop') {
    if (body.trim()) throw new Error('noop 不接受参数');
    return { kind: 'noop', text: '', raw: line };
  }
  if (verb === 'press' || verb === 'hotkey') {
    const key = body.toLowerCase().replace(/\s*\+\s*/g, '+').trim();
    if (!key || key.length > 128 || !/^[\p{L}\p{N}_-]+(?:\+[\p{L}\p{N}_-]+)*$/u.test(key)) throw new Error('按键或组合键无效');
    return tool(verb, 'press_key', { key }, line);
  }
  if (!NUMERIC_VERBS.has(verb)) throw new Error(`不支持的 命令：${verb}`);
  // Tuples and commas are safe numeric separators. Semicolons never conceal another command.
  const tokens = body.replace(/[()[\]]/g, ' ').split(/[\s,，]+/).filter(Boolean);
  const expected = verb === 'drag' || verb === 'scroll' ? 4 : verb === 'wait' ? 1 : 2;
  if (tokens.length !== expected && !(verb === 'click' && tokens.length === 3)) throw new Error(`${verb} 参数数量不正确`);
  if (verb === 'wait') {
    const ms = number(tokens[0]!);
    if (!Number.isInteger(ms) || ms < 0 || ms > 10_000) throw new Error('wait 必须是 0..10000 毫秒整数');
    return { kind: 'wait', ms, raw: line };
  }
  const point = xy(tokens[0]!, tokens[1]!);
  if (verb === 'click' || verb === 'right_click' || verb === 'double_click') {
    const button = verb === 'right_click' ? 'right' : tokens[2]?.toLowerCase();
    if (button && !['left', 'right', 'middle'].includes(button)) throw new Error('点击按键无效');
    return tool(verb, 'tap_screen', { ...point, ...(button ? { button } : {}), ...(verb === 'double_click' ? { clicks: 2 } : {}) }, line);
  }
  if (verb === 'drag') {
    const end = xy(tokens[2]!, tokens[3]!);
    return tool(verb, 'swipe_screen', { fromX: point.x, fromY: point.y, toX: end.x, toY: end.y }, line);
  }
  if (verb === 'scroll') {
    const deltaX = number(tokens[2]!); const deltaY = number(tokens[3]!);
    if (Math.abs(deltaX) > 10_000 || Math.abs(deltaY) > 10_000 || (!deltaX && !deltaY)) throw new Error('滚动增量无效');
    return tool(verb, 'scroll_screen', { ...point, deltaX, deltaY }, line);
  }
  // Logical capabilities: callers must explicitly support move/down/up, never turn them into a click.
  return tool(verb, verb === 'move' ? 'move_pointer' : verb === 'mouse_down' ? 'pointer_down' : 'pointer_up', point, line);
}

export function parseScreenActionLines(text: string): ScreenAction[] {
  const actions: ScreenAction[] = [];
  for (const line of text.split(/\r?\n/)) {
    const action = parseScreenActionLine(line);
    if (action) actions.push(action);
  }
  return actions;
}

export interface ActionLineParserOptions {
  /** Fast-brain conversational replies sometimes arrive as plain text without `say "..."`. */
  readonly fallbackSpeech?: boolean;
}

/** Normalize spoken text into a `say` command line so memory/history keep the command format. */
export function sayActionLine(text: string): string {
  const escaped = text.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return `say "${escaped}"`;
}

function fallbackSpeechLine(raw: string): ScreenAction | null {
  const line = clean(raw);
  // Never turn markup / JSON / code fences into speech; those are malformed model output.
  if (!line || /^[{[<`]/.test(line)) return null;
  return { kind: 'say', text: line, raw: sayActionLine(line) };
}

/** Streaming feed emits only complete lines; after a malformed line the parser stays failed closed. */
export class ActionLineParser {
  private buffer = '';
  private failed = false;
  constructor(private readonly options: ActionLineParserOptions = {}) {}
  private parse(line: string): ScreenAction | null {
    try {
      return parseScreenActionLine(line);
    } catch (error) {
      if (this.options.fallbackSpeech && error instanceof Error && /^不支持的 (?:动作格式|命令：)/.test(error.message)) {
        const fallback = fallbackSpeechLine(line);
        if (fallback) return fallback;
      }
      throw error;
    }
  }
  feed(chunk: string): ScreenAction[] {
    if (this.failed) throw new Error('动作流已失效');
    this.buffer += chunk;
    const actions: ScreenAction[] = [];
    try {
      while (this.buffer.includes('\n')) {
        const end = this.buffer.indexOf('\n');
        const line = this.buffer.slice(0, end).replace(/\r$/, '');
        this.buffer = this.buffer.slice(end + 1);
        const action = this.parse(line);
        if (action) actions.push(action);
      }
      if (this.buffer.length > MAX_LINE) throw new Error('动作流行过长');
      return actions;
    } catch (error) { this.failed = true; this.buffer = ''; throw error; }
  }
  flush(): ScreenAction[] {
    if (this.failed) throw new Error('动作流已失效');
    const tail = this.buffer;
    this.buffer = '';
    if (!tail.trim()) return [];
    try { const action = this.parse(tail.replace(/\r$/, '')); return action ? [action] : []; }
    catch (error) { this.failed = true; throw error; }
  }
}

const DESTRUCTIVE_PARTIAL = /(?:删|清空|卸载|发送|发出|提交|付款|支付|关闭|退出|重启|关机|\b(?:delete|remove|rm|send|submit|pay|purchase|close|quit|exit|kill|shutdown)\b)/i;
const OPEN_INTENT = /(?:打开|启动|切到|切换|进入|回到|进一下|开一下|\b(?:open|launch|start|go to|visit|switch to)\b)/i;

export function isIncompleteSpeech(text: string): boolean {
  const words = text.trim().replace(/[，。！？,.!?\s]+$/u, '');
  return !words || /^(?:嗯+|呃+|啊+|请|帮我|请帮我|我想|我要|那个|然后|(?:请|帮我|请帮我)?(?:打开|启动|进入|切到|切换到)|please|please\s+(?:open|launch)|open|launch|start|go\s+to|switch\s+to)$/i.test(words);
}

export function isScreenActionAllowedOnPartial(action: ScreenAction, partialText: string, options: { readonly allowClick?: boolean } = {}): boolean {
  if (action.kind === 'say' || action.kind === 'noop' || action.kind === 'wait' || action.kind === 'ink') return true;
  if (action.kind !== 'tool' || isIncompleteSpeech(partialText) || DESTRUCTIVE_PARTIAL.test(partialText)) return false;
  if (action.tool === 'open_app' || action.tool === 'open_url') return OPEN_INTENT.test(partialText);
  if (action.tool === 'scroll_screen') return /(?:滑|滚动|翻|scroll|swipe)/i.test(partialText);
  return action.tool === 'tap_screen' && (action.verb === 'click' || action.verb === 'double_click') && options.allowClick === true;
}

/** Small source-aligned keyword preparation; returned logical capabilities still require runtime permission/target checks. */
export function matchPartialPreparation(text: string, target = 'macos'): ScreenAction | null {
  if (isIncompleteSpeech(text) || DESTRUCTIVE_PARTIAL.test(text) || !OPEN_INTENT.test(text)) return null;
  const sites: ReadonlyArray<readonly [RegExp, string]> = [
    [/(?:bilibili|b站|哔哩哔哩)/i, 'https://www.bilibili.com'], [/\bgithub\b/i, 'https://github.com'],
    [/\barxiv\b/i, 'https://arxiv.org'], [/(?:\byoutube\b|油管)/i, 'https://www.youtube.com'],
    [/(?:\bgoogle\b|谷歌搜索)/i, 'https://www.google.com'], [/(?:百度|\bbaidu\b)/i, 'https://www.baidu.com'],
  ];
  for (const [pattern, url] of sites) if (pattern.test(text)) return parseScreenActionLine(`open_url "${url}"`);
  const apps: ReadonlyArray<readonly [RegExp, string]> = [
    [/(?:微信|wechat)/i, 'WeChat'], [/(?:飞书|lark|feishu)/i, 'Lark'], [/(?:计算器|calculator)/i, 'Calculator'],
    [/(?:谷歌浏览器|浏览器|chrome)/i, 'Google Chrome'], [/(?:系统设置|设置|settings)/i, target === 'macos' ? 'System Settings' : 'Settings'],
    [/(?:备忘录|notes|notepad)/i, target === 'windows' ? 'Notepad' : 'Notes'], [/(?:vs\s*code|visual studio code)/i, 'Visual Studio Code'],
  ];
  for (const [pattern, app] of apps) if (pattern.test(text)) return parseScreenActionLine(`open_app "${app}"`);
  return null;
}
