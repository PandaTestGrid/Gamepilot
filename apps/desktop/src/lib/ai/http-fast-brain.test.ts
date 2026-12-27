import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiChatEventPayload, AiChatStartParams } from '@/lib/rpc';
import { runHttpFastTurn, type HttpFastOptions } from './http-fast-brain';

const mocks = vi.hoisted(() => ({ chatOnce: vi.fn() }));
vi.mock('./ai-chat-once', () => ({ chatOnce: mocks.chatOnce }));

type StreamOptions = {
  signal: AbortSignal;
  onDelta: (payload: AiChatEventPayload) => void;
};

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: Error) => void } {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function delta(options: StreamOptions, content: string, reasoning?: string): void {
  options.onDelta({ requestId: 'fast-test', kind: 'delta', content, reasoning });
}

function done(content: string): AiChatEventPayload {
  return { requestId: 'fast-test', kind: 'done', content };
}

function input(overrides: Partial<HttpFastOptions> = {}): HttpFastOptions {
  return {
    model: { baseUrl: 'https://gateway.example/v1', apiKey: '', model: 'vision-fast' },
    goal: '打开设置',
    frameDataUrl: 'data:image/jpeg;base64,FRAME',
    timeline: [{ at: 1000, kind: 'slow', text: '先点击设置图标' }],
    execute: vi.fn().mockResolvedValue('已点击'),
    ...overrides,
  };
}

async function flush(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
}

beforeEach(() => { mocks.chatOnce.mockReset(); });

describe('HTTP fast brain streaming', () => {
  it('sends one immutable system prefix and a goal/screenshot/timeline user message without tools', async () => {
    mocks.chatOnce.mockResolvedValue(done('{"type":"answer","text":"你好"}'));
    await runHttpFastTurn(input());
    await runHttpFastTurn(input({ goal: '另一目标', frameDataUrl: 'data:image/jpeg;base64,NEXT', timeline: [] }));
    const first = mocks.chatOnce.mock.calls[0]![0] as Omit<AiChatStartParams, 'requestId'>;
    const second = mocks.chatOnce.mock.calls[1]![0] as Omit<AiChatStartParams, 'requestId'>;
    expect(first).toMatchObject({ maxTokens: 768, reasoningEffort: 'off', temperature: 0.1, model: 'vision-fast' });
    expect(first).not.toHaveProperty('tools');
    expect(first).not.toHaveProperty('toolChoice');
    expect(first.messages.map((message) => message.role)).toEqual(['system', 'user']);
    expect(first.messages[0]).toEqual(second.messages[0]);
    expect(JSON.stringify(first.messages[0])).not.toContain('先点击设置图标');
    expect(JSON.stringify(first.messages[1])).toContain('打开设置');
    expect(JSON.stringify(first.messages[1])).toContain('先点击设置图标');
    expect(JSON.stringify(first.messages[1])).toContain('data:image/jpeg;base64,FRAME');
    const stream = mocks.chatOnce.mock.calls[0]![1] as StreamOptions;
    expect(typeof stream.onDelta).toBe('function');
    expect(stream.signal).toBeInstanceOf(AbortSignal);
  });

  it('executes a complete streaming line before done and cancels only generation', async () => {
    const generation = deferred<AiChatEventPayload>();
    let stream!: StreamOptions;
    mocks.chatOnce.mockImplementation((_params: unknown, options: StreamOptions) => {
      stream = options;
      options.signal.addEventListener('abort', () => generation.reject(new DOMException('cancelled', 'AbortError')));
      return generation.promise;
    });
    const controller = new AbortController();
    const options = input({ signal: controller.signal });
    const turn = runHttpFastTurn(options);
    await flush();
    delta(stream, '{"tool":"tap_screen","arguments":{"x":0.2,');
    await flush();
    expect(options.execute).not.toHaveBeenCalled();
    delta(stream, '"y":0.3}}\n');
    await expect(turn).resolves.toEqual({ kind: 'action', tool: 'tap_screen', content: '已点击' });
    expect(options.execute).toHaveBeenCalledExactlyOnceWith('tap_screen', '{"x":0.2,"y":0.3}');
    expect(stream.signal.aborted).toBe(true);
    expect(controller.signal.aborted).toBe(false);
  });

  it('locks the first action across multiple lines, late deltas and duplicated done content', async () => {
    const generation = deferred<AiChatEventPayload>();
    let stream!: StreamOptions;
    mocks.chatOnce.mockImplementation((_params: unknown, options: StreamOptions) => { stream = options; return generation.promise; });
    const execution = deferred<string>();
    const execute = vi.fn(() => execution.promise);
    const turn = runHttpFastTurn(input({ execute }));
    await flush();
    const line = '{"tool":"tap_screen","arguments":{"x":0.2,"y":0.3}}';
    delta(stream, `${line}\n${line}\n`);
    delta(stream, `${line}\n`);
    generation.resolve(done(`${line}\n${line}`));
    await flush();
    expect(execute).toHaveBeenCalledTimes(1);
    execution.resolve('唯一结果');
    await expect(turn).resolves.toEqual({ kind: 'action', tool: 'tap_screen', content: '唯一结果' });
  });

  it.each(['answer', 'done', 'wait'] as const)('returns %s without executing a device tool', async (type) => {
    mocks.chatOnce.mockImplementation((_params: unknown, options: StreamOptions) => {
      delta(options, `${JSON.stringify({ type, text: '简短说明' })}\r\n`);
      return Promise.reject(new DOMException('self cancellation', 'AbortError'));
    });
    const options = input();
    await expect(runHttpFastTurn(options)).resolves.toEqual({ kind: type, text: '简短说明' });
    expect(options.execute).not.toHaveBeenCalled();
  });

  it('ignores reasoning deltas instead of dispatching commands from them', async () => {
    mocks.chatOnce.mockImplementation((_params: unknown, options: StreamOptions) => {
      delta(options, '', '{"tool":"tap_screen","arguments":{"x":0.2,"y":0.3}}\n');
      return Promise.resolve(done('{"type":"wait","text":"观察"}'));
    });
    const options = input();
    await expect(runHttpFastTurn(options)).resolves.toEqual({ kind: 'wait', text: '观察' });
    expect(options.execute).not.toHaveBeenCalled();
  });

  it('flushes the un-terminated first line exactly once on successful done', async () => {
    const line = '{"tool":"tap_screen","arguments":{"x":0,"y":1}}';
    mocks.chatOnce.mockImplementation((_params: unknown, options: StreamOptions) => {
      delta(options, line);
      return Promise.resolve(done(`${line}\n${line}`));
    });
    const options = input();
    await expect(runHttpFastTurn(options)).resolves.toMatchObject({ kind: 'action', tool: 'tap_screen' });
    expect(options.execute).toHaveBeenCalledExactlyOnceWith('tap_screen', '{"x":0,"y":1}');
  });

  it('uses accumulated deltas when done has no content', async () => {
    mocks.chatOnce.mockImplementation((_params: unknown, options: StreamOptions) => {
      delta(options, '{"type":"done","text":"请慢脑验收"}');
      return Promise.resolve(done(''));
    });
    await expect(runHttpFastTurn(input())).resolves.toEqual({ kind: 'done', text: '请慢脑验收' });
  });

  it('accepts blank leading lines but never skips an invalid nonempty first line', async () => {
    mocks.chatOnce.mockImplementation((_params: unknown, options: StreamOptions) => {
      delta(options, '\n \r\nnot JSON\n{"tool":"tap_screen","arguments":{"x":0.2,"y":0.3}}\n');
      return Promise.resolve(done('{"tool":"tap_screen","arguments":{"x":0.2,"y":0.3}}'));
    });
    const options = input();
    await expect(runHttpFastTurn(options)).rejects.toThrow('JSON');
    expect(options.execute).not.toHaveBeenCalled();
  });

  it.each([
    { kind: 'done', cancelled: true },
    { kind: 'delta' },
    { kind: 'error', error: 'stream failed' },
  ] as const)('does not flush a partial command on unsuccessful completion: $kind', async (end) => {
    mocks.chatOnce.mockImplementation((_params: unknown, options: StreamOptions) => {
      const line = '{"tool":"tap_screen","arguments":{"x":0.2,"y":0.3}}';
      delta(options, line);
      return Promise.resolve({ requestId: 'fast-test', content: line, ...end });
    });
    const options = input();
    await expect(runHttpFastTurn(options)).rejects.toThrow();
    expect(options.execute).not.toHaveBeenCalled();
  });

  it('poisons an overlong streaming line instead of accepting later valid done content', async () => {
    mocks.chatOnce.mockImplementation((_params: unknown, options: StreamOptions) => {
      delta(options, '{'.repeat(20_000));
      return Promise.resolve(done('{"tool":"tap_screen","arguments":{"x":0.2,"y":0.3}}'));
    });
    const options = input();
    await expect(runHttpFastTurn(options)).rejects.toThrow('过长');
    expect(options.execute).not.toHaveBeenCalled();
  });

  it('does not flush a partial command on a model error', async () => {
    mocks.chatOnce.mockImplementation((_params: unknown, options: StreamOptions) => {
      delta(options, '{"tool":"tap_screen","arguments":{"x":0.2,"y":0.3}}');
      return Promise.reject(new Error('network failed'));
    });
    const options = input();
    await expect(runHttpFastTurn(options)).rejects.toThrow('network failed');
    expect(options.execute).not.toHaveBeenCalled();
  });

  it('handles late provider errors after action selection without an unhandled rejection', async () => {
    const generation = deferred<AiChatEventPayload>();
    mocks.chatOnce.mockImplementation((_params: unknown, options: StreamOptions) => {
      delta(options, '{"tool":"tap_screen","arguments":{"x":0.2,"y":0.3}}\n');
      return generation.promise;
    });
    await expect(runHttpFastTurn(input())).resolves.toMatchObject({ kind: 'action' });
    generation.reject(new Error('late provider error'));
    await flush();
  });
});

describe('HTTP fast brain validation', () => {
  it.each(['delegate_task', 'delegate', 'task', 'workflow', 'run_workflow', 'bash', 'run_bash', 'capture_screen', 'unknown', 'constructor', '__proto__'])('rejects %s outside current direct tools', async (tool) => {
    mocks.chatOnce.mockResolvedValue(done(JSON.stringify({ tool, arguments: {} })));
    const options = input();
    await expect(runHttpFastTurn(options)).rejects.toThrow('工具');
    expect(options.execute).not.toHaveBeenCalled();
  });

  it.each([
    '{"tool":"tap_screen","arguments":{"x":20,"y":0.3}}',
    '{"tool":"tap_screen","arguments":{"x":-0.1,"y":0.3}}',
    '{"tool":"tap_screen","arguments":{"x":"0.2","y":0.3}}',
    '{"tool":"tap_screen","arguments":{"x":1e999,"y":0.3}}',
    '{"tool":"tap_screen","arguments":{"x":0.2}}',
    '{"tool":"swipe_screen","arguments":{"fromX":0.1,"fromY":0.2,"toX":2,"toY":0.3}}',
    '{"tool":"type_text","arguments":{}}',
    '{"tool":"type_text","arguments":{"text":"  "}}',
    '{"tool":"press_key","arguments":{"key":""}}',
    '{"tool":"key_down","arguments":{"key":12}}',
    '{"tool":"set_held_keys","arguments":{"keys":["w",12]}}',
    '{"tool":"keyboard_control","arguments":{"mode":"native","events":[]}}',
    '{"tool":"keyboard_control","arguments":{"mode":"native","events":[{"atMs":0,"phase":"down"}]}}',
    '{"tool":"keyboard_control","arguments":{"mode":"native","events":[{"atMs":0,"phase":"down","key":"w","keycode":87}]}}',
    '{"tool":"android_key","arguments":{"key":"rm -rf"}}',
    '{"tool":"ios_key","arguments":{}}',
    '{"tool":"swipe_direction","arguments":{"direction":"constructor"}}',
    '{"tool":"windows_shortcut","arguments":{"action":"__proto__"}}',
    '{"tool":"macos_shortcut","arguments":{"action":"unknown"}}',
    '{"tool":"mouse_scroll","arguments":{"direction":"left"}}',
    '{"tool":"android_launch_app","arguments":{"app":""}}',
    '{"tool":"tap_screen","arguments":{"x":0.2,"y":0.3,"code":"eval()"}}',
    '{"tool":"tap_screen"}',
    '{"tool":"tap_screen","arguments":"{\\"x\\":0.2,\\"y\\":0.3}"}',
    '{"tool":"tap_screen","arguments":[]}',
    '{"tool":"tap_screen","arguments":{"x":0.2,"y":0.3},"type":"done","text":"ok"}',
    '{"type":"answer"}',
    '{"type":"answer","text":""}',
    '{"type":"invalid","text":"ok"}',
    '[{"tool":"tap_screen","arguments":{"x":0.2,"y":0.3}}]',
    '```json\n{"type":"done","text":"ok"}\n```',
    'tap_screen({x:0.2,y:0.3})',
  ])('rejects malformed or unvalidated output: %s', async (content) => {
    mocks.chatOnce.mockResolvedValue(done(content));
    const options = input();
    await expect(runHttpFastTurn(options)).rejects.toThrow();
    expect(options.execute).not.toHaveBeenCalled();
  });

  it.each([
    ['tap_screen', { x: 0.2, y: 0.3, button: 'right' }],
    ['swipe_screen', { fromX: 0.1, fromY: 0.2, toX: 0.8, toY: 0.9, durationMs: 300 }],
    ['type_text', { text: '  hello 世界\n' }],
    ['press_key', { key: 'Enter' }],
    ['key_down', { key: 'w' }],
    ['key_up', { key: 'w' }],
    ['set_held_keys', { keys: ['w', 'a'] }],
    ['set_held_keys', { keys: [] }],
    ['release_all', {}],
    ['get_input_state', {}],
    ['keyboard_control', { mode: 'native', events: [{ atMs: 0, phase: 'down', key: 'w' }, { atMs: 100, phase: 'up', key: 'w' }] }],
    ['android_key', { key: 'back' }],
    ['ios_key', { key: 'home' }],
    ['android_launch_app', { app: 'com.example.game' }],
    ['swipe_direction', { direction: 'up' }],
    ['windows_shortcut', { action: 'copy' }],
    ['macos_shortcut', { action: 'spotlight' }],
    ['mouse_scroll', { direction: 'down', amount: 3 }],
  ] as const)('validates current direct tool %s before execution', async (tool, argumentsValue) => {
    mocks.chatOnce.mockResolvedValue(done(JSON.stringify({ tool, arguments: argumentsValue })));
    const options = input();
    await expect(runHttpFastTurn(options)).resolves.toMatchObject({ kind: 'action', tool });
    expect(options.execute).toHaveBeenCalledExactlyOnceWith(tool, JSON.stringify(argumentsValue));
  });

  it('rejects empty and overlong output without executing', async () => {
    for (const content of ['', ' '.repeat(20_000), '{'.repeat(20_000)]) {
      mocks.chatOnce.mockResolvedValue(done(content));
      const options = input();
      await expect(runHttpFastTurn(options)).rejects.toThrow();
      expect(options.execute).not.toHaveBeenCalled();
    }
  });
});

describe('HTTP fast brain cancellation and execution errors', () => {
  it('does not start a model request for an already aborted caller', async () => {
    const controller = new AbortController();
    controller.abort();
    const options = input({ signal: controller.signal });
    await expect(runHttpFastTurn(options)).rejects.toMatchObject({ name: 'AbortError' });
    expect(mocks.chatOnce).not.toHaveBeenCalled();
    expect(options.execute).not.toHaveBeenCalled();
  });

  it('links caller cancellation to generation, rejects promptly and ignores late commands', async () => {
    let stream!: StreamOptions;
    const generation = deferred<AiChatEventPayload>();
    mocks.chatOnce.mockImplementation((_params: unknown, options: StreamOptions) => { stream = options; return generation.promise; });
    const controller = new AbortController();
    const options = input({ signal: controller.signal });
    const turn = runHttpFastTurn(options);
    const rejection = expect(turn).rejects.toMatchObject({ name: 'AbortError' });
    await flush();
    controller.abort();
    delta(stream, '{"tool":"tap_screen","arguments":{"x":0.2,"y":0.3}}\n');
    generation.reject(new DOMException('cancelled', 'AbortError'));
    await rejection;
    expect(stream.signal.aborted).toBe(true);
    expect(options.execute).not.toHaveBeenCalled();
  });

  it('checks caller cancellation again immediately before execute after selecting a line', async () => {
    const controller = new AbortController();
    mocks.chatOnce.mockImplementation((_params: unknown, options: StreamOptions) => {
      options.signal.addEventListener('abort', () => controller.abort(), { once: true });
      delta(options, '{"tool":"tap_screen","arguments":{"x":0.2,"y":0.3}}\n');
      return Promise.reject(new DOMException('self cancellation', 'AbortError'));
    });
    const options = input({ signal: controller.signal });
    await expect(runHttpFastTurn(options)).rejects.toMatchObject({ name: 'AbortError' });
    expect(options.execute).not.toHaveBeenCalled();
  });

  it('propagates execute rejection once and ignores remaining generation', async () => {
    mocks.chatOnce.mockImplementation((_params: unknown, options: StreamOptions) => {
      delta(options, '{"tool":"tap_screen","arguments":{"x":0.2,"y":0.3}}\n');
      return Promise.reject(new DOMException('self cancellation', 'AbortError'));
    });
    const options = input({ execute: vi.fn().mockRejectedValue(new Error('device unavailable')) });
    await expect(runHttpFastTurn(options)).rejects.toThrow('device unavailable');
    expect(options.execute).toHaveBeenCalledTimes(1);
  });

  it('handles a synchronous executor failure without an unhandled rejection', async () => {
    mocks.chatOnce.mockResolvedValue(done('{"tool":"press_key","arguments":{"key":"Enter"}}'));
    const execute = vi.fn(() => { throw new Error('sync failure'); });
    await expect(runHttpFastTurn(input({ execute }))).rejects.toThrow('sync failure');
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('cancels promptly during execution and handles a later executor rejection', async () => {
    const controller = new AbortController();
    const execution = deferred<string>();
    const execute = vi.fn(() => execution.promise);
    mocks.chatOnce.mockImplementation((_params: unknown, options: StreamOptions) => {
      delta(options, '{"tool":"tap_screen","arguments":{"x":0.2,"y":0.3}}\n');
      return Promise.reject(new DOMException('self cancellation', 'AbortError'));
    });
    const turn = runHttpFastTurn(input({ signal: controller.signal, execute }));
    const rejection = expect(turn).rejects.toMatchObject({ name: 'AbortError' });
    await flush();
    expect(execute).toHaveBeenCalledTimes(1);
    controller.abort();
    await rejection;
    execution.reject(new Error('late device error'));
    await flush();
  });

  it('propagates synchronous chatOnce failure without leaving an unhandled promise', async () => {
    mocks.chatOnce.mockImplementation(() => { throw new Error('sync model failure'); });
    const options = input();
    await expect(runHttpFastTurn(options)).rejects.toThrow('sync model failure');
    expect(options.execute).not.toHaveBeenCalled();
  });

  it('removes the caller abort listener after successful completion', async () => {
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, 'removeEventListener');
    mocks.chatOnce.mockResolvedValue(done('{"type":"wait","text":""}'));
    await runHttpFastTurn(input({ signal: controller.signal }));
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
  });
});
