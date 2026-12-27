import { describe, expect, it } from 'vitest';
import {
  ActionLineParser,
  isIncompleteSpeech,
  isScreenActionAllowedOnPartial,
  matchPartialPreparation,
  parseScreenActionLine,
  parseScreenActionLines,
} from './action-language';

const args = (line: string): Record<string, unknown> => {
  const action = parseScreenActionLine(line);
  if (action?.kind !== 'tool') throw new Error('Expected tool action');
  return JSON.parse(action.argsJson) as Record<string, unknown>;
};

describe('plain-text action grammar', () => {
  it('normalizes the original 0..1000 grid and preserves boundary coordinates', () => {
    expect(args('click 250 750')).toEqual({ x: 0.25, y: 0.75 });
    expect(args('right_click 0 1000')).toEqual({ x: 0, y: 1, button: 'right' });
    expect(args('click (500, 250) right')).toEqual({ x: 0.5, y: 0.25, button: 'right' });
    expect(args('click 0.25 0.75')).toEqual({ x: 0.25, y: 0.75 });
    expect(args('click 1 1')).toEqual({ x: 0.001, y: 0.001 });
  });

  it('does not silently degrade double-click, pointer move, scroll or app launch', () => {
    expect(args('double_click 100 200')).toEqual({ x: 0.1, y: 0.2, clicks: 2 });
    expect(parseScreenActionLine('move 100 200')).toMatchObject({ kind: 'tool', tool: 'move_pointer', verb: 'move' });
    expect(parseScreenActionLine('scroll 300 400 0 -120')).toMatchObject({ kind: 'tool', tool: 'scroll_screen' });
    expect(args('scroll 300 400 0 -120')).toEqual({ x: 0.3, y: 0.4, deltaX: 0, deltaY: -120 });
    expect(parseScreenActionLine('open_app "Google Chrome"')).toMatchObject({ kind: 'tool', tool: 'open_app' });
    expect(args('open_app "Google Chrome"')).toEqual({ app: 'Google Chrome' });
  });

  it('maps drag, text and hotkeys without running any code', () => {
    expect(args('drag 100 200 800 900')).toEqual({ fromX: 0.1, fromY: 0.2, toX: 0.8, toY: 0.9 });
    expect(args('press CTRL+SHIFT+A')).toEqual({ key: 'ctrl+shift+a' });
    expect(args('hotkey cmd + c')).toEqual({ key: 'cmd+c' });
    expect(args('type "你好\\n世界\\t\\"引号\\""')).toEqual({ text: '你好\n世界\t"引号"' });
    expect(args("type 'It\\'s fine' ")).toEqual({ text: "It's fine" });
  });

  it('preserves literal path backslashes and non-special escapes in quoted text', () => {
    expect(args(String.raw`type "C:\Users\person\project"`)).toEqual({ text: String.raw`C:\Users\person\project` });
  });

  it('say is nonterminal and may share a generation with done', () => {
    const actions = parseScreenActionLines('say "现在已打开设置"\ndone "opened"\n');
    expect(actions.map((action) => action.kind)).toEqual(['say', 'done']);
    expect(actions[0]).toMatchObject({ text: '现在已打开设置' });
    expect(parseScreenActionLine("say It's already visible")).toMatchObject({ kind: 'say', text: "It's already visible" });
    expect(parseScreenActionLine('reply “你好”')).toMatchObject({ kind: 'say', text: '你好' });
    expect(parseScreenActionLine('answer "ok"')).toMatchObject({ kind: 'say', text: 'ok' });
  });

  it('parses control commands separately from GUI commands', () => {
    expect(parseScreenActionLine('wait 350')).toMatchObject({ kind: 'wait', ms: 350 });
    expect(parseScreenActionLine('noop')).toMatchObject({ kind: 'noop', text: '' });
    expect(parseScreenActionLine('escalate "需要回看上一帧"')).toMatchObject({ kind: 'escalate', text: '需要回看上一帧' });
    expect(parseScreenActionLine('plan')).toMatchObject({ kind: 'escalate' });
    expect(parseScreenActionLine('done')).toMatchObject({ kind: 'done', text: '' });
  });

  it('supports harmless formatting and comments, including literal hash in strings', () => {
    expect(parseScreenActionLine('')).toBeNull();
    expect(parseScreenActionLine('# state: 正在加载')).toBeNull();
    expect(parseScreenActionLine('```')).toBeNull();
    expect(args('1. `click 100 200` # comment')).toEqual({ x: 0.1, y: 0.2 });
    expect(parseScreenActionLine('say "#not a comment" # comment')).toMatchObject({ text: '#not a comment' });
  });

  it.each([
    'click -1 200', 'click 1001 200', 'click 100 NaN', 'click Infinity 200',
    'click 100', 'click 100 200 invalid', 'click 100 200 left EXTRA',
    'drag 1 2 3', 'wait -1', 'wait 10001', 'scroll 100 200 0 NaN',
    'type "unterminated', 'press ctrl++a', 'say ""', 'type ""',
    'run_bash rm -rf /', 'eval alert(1)', 'delegate_task "do it"', 'unknown 1 2',
    'open_url "javascript:alert(1)"', 'open_url "file:///tmp/secret"',
    '<|DSML|invoke name="click">1 2', '{"verb":"click","x":1,"y":2}',
  ])('fails closed on malformed, out-of-range or unsupported line: %s', (line) => {
    expect(() => parseScreenActionLine(line)).toThrow();
  });

  it('ignores a leading timestamp prefix before the command verb', () => {
    expect(parseScreenActionLine('[2026-12-27T17:09:30.179Z] say "我看到了"')).toMatchObject({ kind: 'say', text: '我看到了' });
    expect(parseScreenActionLine('[2026-12-28 01:09:30] click 100 200')).toMatchObject({ kind: 'tool', verb: 'click' });
  });

  it('does not accept multiple executable commands hidden in one line', () => {
    expect(() => parseScreenActionLine('click 100 200; click 300 400')).toThrow();
    expect(() => parseScreenActionLine('click 100 200\nclick 300 400')).toThrow();
  });

  it('keeps quoted phrases inside spoken text while still rejecting commands packed on one line', () => {
    expect(parseScreenActionLine('say "你可以说“打开设置”"')).toMatchObject({ kind: 'say', text: '你可以说"打开设置"' });
    expect(parseScreenActionLine('say "他说"你好"然后走了"')).toMatchObject({ kind: 'say', text: '他说"你好"然后走了' });
    expect(() => parseScreenActionLine('say "第一句" done "第二句"')).toThrow('文本包含未转义的引号或多条命令');
  });

  it('fast parser turns unformatted conversational lines into speech while still failing markup', () => {
    const parser = new ActionLineParser({ fallbackSpeech: true });
    expect(parser.feed('当然可以！你想让我做什么？\n')).toEqual([
      { kind: 'say', text: '当然可以！你想让我做什么？', raw: 'say "当然可以！你想让我做什么？"' },
    ]);
    expect(parser.feed('Sure I can help.\n')).toEqual([
      { kind: 'say', text: 'Sure I can help.', raw: 'say "Sure I can help."' },
    ]);
    expect(() => new ActionLineParser({ fallbackSpeech: true }).feed('{"verb":"click"}\n')).toThrow('不支持的 动作格式');
    expect(() => new ActionLineParser({ fallbackSpeech: true }).feed('<|DSML|invoke name="click">1 2\n')).toThrow('不支持的 动作格式');
    expect(() => new ActionLineParser({ fallbackSpeech: true }).feed('click 100\n')).toThrow('click 参数数量不正确');
  });

  it('stream parser waits for complete lines and handles split unicode/CRLF chunks', () => {
    const parser = new ActionLineParser();
    expect(parser.feed('say "你')).toEqual([]);
    expect(parser.feed('好"\r\nclick 50')).toEqual([expect.objectContaining({ kind: 'say', text: '你好' })]);
    expect(parser.feed('0 500\n')).toEqual([expect.objectContaining({ kind: 'tool', tool: 'tap_screen' })]);
    expect(parser.feed('done "ok"')).toEqual([]);
    expect(parser.flush()).toEqual([expect.objectContaining({ kind: 'done', text: 'ok' })]);
    expect(parser.flush()).toEqual([]);
  });

  it('stream parser never skips a malformed first line to run the next', () => {
    const parser = new ActionLineParser();
    expect(() => parser.feed('click -1 2\nclick 100 200\n')).toThrow();
    expect(() => parser.feed('say "ok"\n')).toThrow();
  });
});

describe('partial speech preparation boundaries', () => {
  it('only allows reversible preparation and not premature completion or text entry', () => {
    const open = parseScreenActionLine('open_app "微信"');
    const say = parseScreenActionLine('say "正在准备"');
    expect(open && isScreenActionAllowedOnPartial(open, '帮我打开微信，然后')).toBe(true);
    expect(say && isScreenActionAllowedOnPartial(say, '帮我')).toBe(true);
    for (const line of ['done "ok"', 'type "发送消息"', 'press enter', 'hotkey ctrl+s', 'escalate "x"']) {
      const action = parseScreenActionLine(line);
      expect(action && isScreenActionAllowedOnPartial(action, '帮我打开微信')).toBe(false);
    }
  });

  it('requires a known reversible click target and rejects destructive partial intent', () => {
    const click = parseScreenActionLine('click 500 500');
    expect(click && isScreenActionAllowedOnPartial(click, '打开设置')).toBe(false);
    expect(click && isScreenActionAllowedOnPartial(click, '打开设置', { allowClick: true })).toBe(true);
    expect(click && isScreenActionAllowedOnPartial(click, '打开设置，然后删除文件', { allowClick: true })).toBe(false);
    const open = parseScreenActionLine('open_app "微信"');
    expect(open && isScreenActionAllowedOnPartial(open, '打开微信并发送消息')).toBe(false);
  });

  it('detects genuinely incomplete prefixes without blocking a resolved opening target', () => {
    for (const text of ['', '嗯', '帮我', '请帮我打开', 'open', 'go to']) expect(isIncompleteSpeech(text)).toBe(true);
    expect(isIncompleteSpeech('帮我打开微信，然后')).toBe(false);
    expect(matchPartialPreparation('帮我打开微信然后', 'android')).toMatchObject({ kind: 'tool', tool: 'open_app' });
    expect(matchPartialPreparation('打开 GitHub', 'macos')).toMatchObject({ kind: 'tool', tool: 'open_url' });
    expect(matchPartialPreparation('打开微信发送消息', 'android')).toBeNull();
    expect(matchPartialPreparation('帮我打开', 'android')).toBeNull();
  });

  it('parses zero-click overlay ink commands with normalized coordinates and options', () => {
    expect(parseScreenActionLine('pen 100 200 300 400 color=red width=6 ttl=8000')).toMatchObject({
      kind: 'ink',
      instruction: { shape: 'pen', points: [[0.1, 0.2], [0.3, 0.4]], color: 'red', width: 6, ttlMs: 8000 },
    });
    expect(parseScreenActionLine('draw 500 500 0.6 0.7')).toMatchObject({
      kind: 'ink', instruction: { shape: 'pen', points: [[0.5, 0.5], [0.6, 0.7]] },
    });
    expect(parseScreenActionLine('highlight 100 100 900 100 color=amber')).toMatchObject({
      kind: 'ink', instruction: { shape: 'marker', color: 'amber' },
    });
    expect(parseScreenActionLine('circle 500 500 100 color=blue width=5 ttl=12000')).toMatchObject({
      kind: 'ink', instruction: { shape: 'circle', cx: 0.5, cy: 0.5, r: 0.1, color: 'blue', width: 5, ttlMs: 12000 },
    });
    expect(parseScreenActionLine('ellipse 500 500 100 50 30 color=rose')).toMatchObject({
      kind: 'ink', instruction: { shape: 'ellipse', cx: 0.5, cy: 0.5, rx: 0.1, ry: 0.05, angle: 30, color: 'rose' },
    });
    expect(parseScreenActionLine('label 200 300 "手机在这里" color=amber bg=off ttl=5000')).toMatchObject({
      kind: 'ink', instruction: { shape: 'label', x: 0.2, y: 0.3, text: '手机在这里', color: 'amber', bg: false, ttlMs: 5000 },
    });
    expect(parseScreenActionLine('annotate 100 100 "点这里"')).toMatchObject({
      kind: 'ink', instruction: { shape: 'label', x: 0.1, y: 0.1, text: '点这里' },
    });
    expect(parseScreenActionLine('clear')).toMatchObject({ kind: 'ink', instruction: { shape: 'clear' } });
    expect(parseScreenActionLine('clear_ink')).toMatchObject({ kind: 'ink', instruction: { shape: 'clear' } });
    expect(parseScreenActionLines('pen 100 100 900 900\nlabel 500 500 "标记"\nclear')).toHaveLength(3);
  });

  it('allows overlay ink while the user is still speaking, and fails malformed ink closed', () => {
    const ink = parseScreenActionLine('circle 500 500 100 color=amber');
    expect(ink && isScreenActionAllowedOnPartial(ink, '帮我')).toBe(true);
    expect(() => parseScreenActionLine('circle 500 500 100 color=chartreuse')).toThrow('未知标注颜色');
    expect(() => parseScreenActionLine('pen 100 200 300')).toThrow('成对');
    expect(() => parseScreenActionLine('pen 100 200 300 400 bogus=1')).toThrow('不支持的标注选项');
    expect(() => parseScreenActionLine('circle 500 500')).toThrow('circle 格式');
    expect(() => parseScreenActionLine('ellipse 500 500 100')).toThrow('ellipse 格式');
    expect(() => parseScreenActionLine('label 500 500 nothing')).toThrow('label 格式');
    expect(() => parseScreenActionLine('label 500 500 "x" bg=maybe')).toThrow('bg');
    expect(() => parseScreenActionLine('clear 1')).toThrow('clear 不接受参数');
    expect(() => parseScreenActionLine('pen 100 200 300 400 color=')).toThrow('标注选项格式');
  });
});
