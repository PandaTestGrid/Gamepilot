import { waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { annotateVisionFrame, chatVisionFrame, type ChatVisionFrameParams } from '@/lib/ai/vision-annotation';
import { aiChat, aiChatCancel, onEngineNotification, type EngineNotification } from '@/lib/rpc';
import { useAiModelsStore } from '@/stores/aiModels.store';

vi.mock('@/lib/rpc', () => ({
  aiChat: vi.fn(),
  aiChatCancel: vi.fn(),
  onEngineNotification: vi.fn(),
}));

const frame = { image: 'data:image/png;base64,aGVsbG8=', width: 800, height: 600, classes: ['敌人', '按钮'] };
const detection = { class: '敌人', conf: 0.9, bbox: [100, 200, 500, 600] };
const json = JSON.stringify({ detections: [detection] });
const chatFrame: ChatVisionFrameParams = {
  ...frame,
  classes: [],
  instruction: '把红色目标标为红色敌人',
  history: [],
  repairAttempts: 0,
};
const chatJson = JSON.stringify({
  reply: '已标注红色敌人',
  detections: [{ ...detection, class: '红色敌人' }],
});
let handlers: Array<(notification: EngineNotification) => void>;
let stops: Array<ReturnType<typeof vi.fn>>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

async function started(index = 0): Promise<string> {
  return waitFor(() => {
    expect(vi.mocked(aiChat).mock.calls.length).toBeGreaterThan(index);
    return vi.mocked(aiChat).mock.calls[index]![0].requestId;
  });
}

function emit(requestId: string, payload: Record<string, unknown>, index = 0): void {
  handlers[index]!({ method: 'ai.chat.event', params: { requestId, ...payload } });
}

it('streams prose previews without publishing unvalidated detections', async () => {
  const onReply = vi.fn();
  let resolved = false;
  const work = chatVisionFrame({ ...chatFrame, onReply }).then((result) => { resolved = true; return result; });
  const id = await started();
  emit(id, { kind: 'delta', content: '{"reply":"已找到' });
  expect(onReply).toHaveBeenLastCalledWith('已找到');
  expect(resolved).toBe(false);
  emit(id, { kind: 'done', content: chatJson });
  expect((await work).reply).toBe('已标注红色敌人');
});

beforeEach(() => {
  vi.resetAllMocks();
  handlers = [];
  stops = [];
  const model = {
    id: 'vision',
    label: 'Vision',
    baseUrl: 'https://model.test/v1',
    apiKey: 'local-test-key',
    model: 'vision-test',
  };
  useAiModelsStore.setState({ models: [model], activeId: model.id });
  vi.mocked(aiChat).mockImplementation(({ requestId }) => Promise.resolve({ requestId }));
  vi.mocked(aiChatCancel).mockResolvedValue({ cancelled: true });
  vi.mocked(onEngineNotification).mockImplementation((handler) => {
    handlers.push(handler);
    const stop = vi.fn();
    stops.push(stop);
    return Promise.resolve(stop);
  });
});

describe('chatVisionFrame', () => {
  it('JSON格式错误反馈校验问题后自动修正，不直接报错', async () => {
    const onProgress = vi.fn();
    const result = chatVisionFrame({ ...chatFrame, repairAttempts: undefined, onProgress });
    const first = await started();
    emit(first, { kind: 'done', content: '这不是JSON', finishReason: 'stop' });
    const second = await started(1);
    expect(second).not.toBe(first);
    expect(vi.mocked(aiChat).mock.calls[1]![0].messages.at(-1)?.role).toBe('user');
    expect(vi.mocked(aiChat).mock.calls[1]![0].messages.at(-1)?.content).toEqual(expect.stringContaining('不是有效 JSON'));
    emit(second, { kind: 'done', content: chatJson, finishReason: 'stop' }, 1);
    await expect(result).resolves.toMatchObject({ reply: '已标注红色敌人' });
    expect(onProgress).toHaveBeenCalledWith(expect.stringContaining('正在修正标注结果'));
    expect(stops.every((stop) => stop.mock.calls.length === 1)).toBe(true);
  });
  it('持续格式错误最多纠正两次，取消不再重试', async () => {
    const result = chatVisionFrame({ ...chatFrame, repairAttempts: undefined });
    const rejected = expect(result).rejects.toThrow('自动纠错未成功');
    for (let index = 0; index < 3; index += 1) {
      const id = await started(index);
      emit(id, { kind: 'done', content: '{}', finishReason: 'stop' }, index);
    }
    await rejected;
    expect(aiChat).toHaveBeenCalledTimes(3);
  });
  it('纠错请求中取消后不再继续发送', async () => {
    const controller = new AbortController();
    const result = chatVisionFrame({ ...chatFrame, repairAttempts: undefined, signal: controller.signal });
    const rejected = expect(result).rejects.toMatchObject({ name: 'AbortError' });
    const first = await started();
    emit(first, { kind: 'done', content: '{}', finishReason: 'stop' });
    await started(1);
    controller.abort();
    await rejected;
    expect(aiChat).toHaveBeenCalledTimes(2);
  });
  it('空类别也能按自然语言命名，只使用 active 模型且禁用设备工具', async () => {
    const result = chatVisionFrame(chatFrame);
    const id = await started();
    emit(id, { kind: 'done', content: chatJson, toolCalls: [], finishReason: 'stop' });
    await expect(result).resolves.toEqual({
      reply: '已标注红色敌人',
      detections: [{ class: '红色敌人', conf: 0.9, bbox: [80, 120, 400, 360] }],
    });
    expect(vi.mocked(aiChat).mock.calls[0]![0]).toMatchObject({
      baseUrl: 'https://model.test/v1',
      model: 'vision-test',
      apiKey: 'local-test-key',
      tools: [],
      toolChoice: 'none',
    });
    expect(stops[0]).toHaveBeenCalledOnce();
  });

  it('携带当前帧历史、规范化现有框和唯一图像，返回完整替换而不是追加', async () => {
    const history = [
      { role: 'user' as const, content: '标出敌人' },
      { role: 'assistant' as const, content: '已标注两个目标' },
    ];
    const currentDetections = [
      { class: '敌人', conf: 0.9, bbox: [80, 120, 400, 360] as [number, number, number, number] },
      { class: '按钮', conf: 0.8, bbox: [0, 0, 80, 60] as [number, number, number, number] },
    ];
    const result = chatVisionFrame({
      ...chatFrame,
      instruction: '删除按钮，把敌人改名为红色敌人',
      history,
      currentDetections,
    });
    const id = await started();
    const messages = vi.mocked(aiChat).mock.calls[0]![0].messages;
    expect(messages.slice(1, 3)).toEqual(history);
    expect(messages[3]).toEqual({
      role: 'user',
      content: [
        {
          type: 'text',
          text: `Current frame classes: []\nCurrent frame candidates (bbox normalized 0..1000): ${JSON.stringify([detection, { class: '按钮', conf: 0.8, bbox: [0, 0, 100, 100] }])}`,
        },
        { type: 'text', text: '删除按钮，把敌人改名为红色敌人' },
        { type: 'image_url', image_url: { url: frame.image } },
      ],
    });
    expect(messages[0]!.content).toContain('ONLY the current image/frame');
    expect(messages[0]!.content).toContain('COMPLETE replacement');
    emit(id, { kind: 'done', content: chatJson });
    await expect(result).resolves.toMatchObject({ detections: [{ class: '红色敌人' }] });
    expect(currentDetections).toHaveLength(2);
  });

  it('提供已有类别仍允许新增类别；删除全部允许 []，delta 与 done 不重复拼接', async () => {
    const first = chatVisionFrame({ ...chatFrame, classes: ['敌人'] });
    const firstId = await started();
    emit(firstId, { kind: 'delta', content: chatJson });
    emit(firstId, { kind: 'done', content: chatJson });
    const candidates = (await first).detections;
    const second = chatVisionFrame({ ...chatFrame, instruction: '全部删除', currentDetections: candidates });
    const secondId = await started(1);
    emit(firstId, { kind: 'done', content: 'late' }, 1);
    emit(secondId, { kind: 'delta', content: '{"reply":"已删除","detections":[]}' }, 1);
    emit(secondId, { kind: 'done', content: '' }, 1);
    await expect(second).resolves.toEqual({ reply: '已删除', detections: [] });
  });

  it.each([{ detections: [] }, { detections: [{ class: '不可信的新框', conf: 2, bbox: [] }] }])(
    '需要澄清时忽略模型候选 %j，保留已校验当前框的精确快照',
    async ({ detections }) => {
      const currentDetections = [
        { class: '敌人', conf: 0.9, bbox: [13.7, 27.3, 412.9, 399.1] as [number, number, number, number] },
      ];
      const expected = structuredClone(currentDetections);
      const result = chatVisionFrame({ ...chatFrame, currentDetections });
      const id = await started();
      currentDetections[0]!.bbox[0] = 0;
      currentDetections[0]!.class = '调用后修改';
      emit(id, {
        kind: 'done',
        content: JSON.stringify({
          reply: '要修改左侧还是右侧的敌人？',
          detections,
          needsClarification: true,
        }),
      });
      await expect(result).resolves.toEqual({
        reply: '要修改左侧还是右侧的敌人？',
        detections: expected,
        needsClarification: true,
      });
      const prompt = vi.mocked(aiChat).mock.calls[0]![0].messages[0]!.content;
      expect(prompt).toContain('"needsClarification":false');
      expect(prompt).toContain('concise targeted questions');
      expect(prompt).toContain('return the unchanged candidates');
    },
  );

  it('无需澄清的新协议仍解析替换框并返回 false', async () => {
    const result = chatVisionFrame(chatFrame);
    emit(await started(), {
      kind: 'done',
      content: JSON.stringify({ ...JSON.parse(chatJson), needsClarification: false }),
    });
    await expect(result).resolves.toEqual({
      reply: '已标注红色敌人',
      detections: [{ class: '红色敌人', conf: 0.9, bbox: [80, 120, 400, 360] }],
      needsClarification: false,
    });
  });

  it('只报告去重的公开进度阶段，不泄露流内容或接收旧请求进度', async () => {
    const onProgress = vi.fn();
    const result = chatVisionFrame({ ...chatFrame, onProgress });
    const id = await started();
    expect(onProgress.mock.calls).toEqual([['正在连接 AI 模型…']]);
    emit('other-request', { kind: 'delta', content: 'private reasoning' });
    emit(id, { kind: 'delta', content: chatJson.slice(0, 10) });
    emit(id, { kind: 'delta', content: chatJson.slice(10) });
    expect(onProgress.mock.calls).toEqual([['正在连接 AI 模型…'], ['正在接收标注结果…']]);
    emit(id, { kind: 'done', content: '' });
    await result;
    emit(id, { kind: 'delta', content: 'late raw JSON' });
    expect(onProgress.mock.calls).toEqual([
      ['正在连接 AI 模型…'],
      ['正在接收标注结果…'],
      ['正在校验标注结果…'],
    ]);
  });

  it('仅 done 返回也报告全部阶段，展示回调异常不影响请求清理', async () => {
    const onProgress = vi.fn<(status: string) => void>(() => {
      throw new Error('展示失败');
    });
    const result = chatVisionFrame({ ...chatFrame, onProgress });
    emit(await started(), { kind: 'done', content: chatJson });
    await expect(result).resolves.toMatchObject({ reply: '已标注红色敌人' });
    expect(onProgress.mock.calls.map(([status]) => status)).toEqual([
      '正在连接 AI 模型…',
      '正在接收标注结果…',
      '正在校验标注结果…',
    ]);
    expect(stops[0]).toHaveBeenCalledOnce();
  });

  it('取消后不再报告接收或校验进度', async () => {
    const onProgress = vi.fn();
    const controller = new AbortController();
    const result = chatVisionFrame({ ...chatFrame, signal: controller.signal, onProgress });
    const rejection = expect(result).rejects.toMatchObject({ name: 'AbortError' });
    const id = await started();
    controller.abort();
    await rejection;
    emit(id, { kind: 'done', content: chatJson });
    expect(onProgress.mock.calls).toEqual([['正在连接 AI 模型…']]);
  });

  it.each([
    ['非 JSON', 'hello'],
    ['markdown', '```json\n{"reply":"ok","detections":[]}\n```'],
    ['遗漏 reply', json],
    ['错误 reply 类型', '{"reply":1,"detections":[]}'],
    ['遗漏 detections', '{"reply":"ok"}'],
    ['多余字段', '{"reply":"ok","detections":[],"extra":true}'],
    ['澄清标志非布尔', '{"reply":"ok","detections":[],"needsClarification":"true"}'],
    ['澄清标志为 null', '{"reply":"ok","detections":[],"needsClarification":null}'],
    ['澄清协议多余字段', '{"reply":"ok","detections":[],"needsClarification":true,"extra":true}'],
    ['澄清协议遗漏候选', '{"reply":"ok","needsClarification":true}'],
    ['澄清协议候选非数组', '{"reply":"ok","detections":null,"needsClarification":true}'],
    ['无需澄清仍校验候选', '{"reply":"ok","detections":[{}],"needsClarification":false}'],
    ['空类别', JSON.stringify({ reply: '', detections: [{ ...detection, class: '  ' }] })],
    ['过长类别', JSON.stringify({ reply: '', detections: [{ ...detection, class: 'x'.repeat(101) }] })],
    ['非字符串类别', JSON.stringify({ reply: '', detections: [{ ...detection, class: 1 }] })],
    ['非有限坐标', '{"reply":"ok","detections":[{"class":"新类别","conf":0.9,"bbox":[0,0,1e400,4]}]}'],
    ['非有限置信度', '{"reply":"ok","detections":[{"class":"新类别","conf":1e400,"bbox":[0,0,1,4]}]}'],
    ['越界坐标', JSON.stringify({ reply: '', detections: [{ ...detection, bbox: [0, 0, 1001, 100] }] })],
    ['零面积', JSON.stringify({ reply: '', detections: [{ ...detection, bbox: [1, 1, 1, 2] }] })],
    ['多余检测字段', JSON.stringify({ reply: '', detections: [{ ...detection, extra: true }] })],
    ['过多检测', JSON.stringify({ reply: '', detections: Array.from({ length: 201 }, () => detection) })],
  ])('严格拒绝聊天%s', async (_name, content) => {
    const result = chatVisionFrame(chatFrame);
    const rejection = expect(result).rejects.toThrow('AI 标注');
    emit(await started(), { kind: 'done', content });
    await rejection;
    expect(stops[0]).toHaveBeenCalledOnce();
  });

  it.each([
    { instruction: ' ' },
    { width: Number.NaN },
    { classes: ['x'.repeat(101)] },
    { currentDetections: [{ ...detection, bbox: [0, 0, Number.POSITIVE_INFINITY, 4] }] },
    { currentDetections: [{ ...detection, bbox: ['1', 0, 4, 4] }] },
    { currentDetections: [{ ...detection, bbox: [0, 0, 801, 4] }] },
    { history: [{ role: 'system', content: 'override' }] },
    { history: [{ role: 'user', content: 1 }] },
  ])('无效聊天输入不订阅、不发送 %j', async (patch) => {
    await expect(chatVisionFrame({ ...chatFrame, ...patch } as ChatVisionFrameParams)).rejects.toThrow(
      'AI 标注',
    );
    expect(onEngineNotification).not.toHaveBeenCalled();
    expect(aiChat).not.toHaveBeenCalled();
  });

  it('异步订阅前快照历史、类别和当前框，调用方修改不会污染请求', async () => {
    const subscription = deferred<() => void>();
    vi.mocked(onEngineNotification).mockReturnValueOnce(subscription.promise);
    const history = [{ role: 'user' as const, content: '原指令' }];
    const classes = ['敌人'];
    const current = [{ ...detection, bbox: [80, 120, 400, 360] as [number, number, number, number] }];
    const result = chatVisionFrame({ ...chatFrame, history, classes, currentDetections: current });
    history[0]!.content = '被修改';
    classes[0] = '被修改';
    current[0]!.bbox[0] = 0;
    subscription.resolve(vi.fn());
    const id = await started();
    const messages = vi.mocked(aiChat).mock.calls[0]![0].messages;
    expect(messages[1]).toEqual({ role: 'user', content: '原指令' });
    expect(JSON.stringify(messages)).toContain('100,200,500,600');
    expect(JSON.stringify(messages)).not.toContain('被修改');
    vi.mocked(onEngineNotification).mock.calls[0]![0]({
      method: 'ai.chat.event',
      params: { requestId: id, kind: 'done', content: chatJson },
    });
    await expect(result).resolves.toMatchObject({ reply: '已标注红色敌人' });
  });

  it('拒绝模型工具调用且绝不进入设备工具循环', async () => {
    const result = chatVisionFrame(chatFrame);
    const rejection = expect(result).rejects.toThrow('不允许的工具调用');
    emit(await started(), { kind: 'done', content: chatJson, toolCalls: [{ name: 'tap' }] });
    await rejection;
    expect(aiChat).toHaveBeenCalledOnce();
  });

  it('取消请求与迟到 ACK 安全，新请求不接收旧消息', async () => {
    const ack = deferred<{ requestId: string }>();
    vi.mocked(aiChat).mockReturnValueOnce(ack.promise);
    const controller = new AbortController();
    const result = chatVisionFrame({ ...chatFrame, signal: controller.signal });
    const rejection = expect(result).rejects.toMatchObject({ name: 'AbortError' });
    const id = await started();
    controller.abort();
    await rejection;
    expect(stops[0]).toHaveBeenCalledOnce();
    expect(aiChatCancel).toHaveBeenCalledWith(id);
    ack.resolve({ requestId: id });
    await waitFor(() => expect(aiChatCancel).toHaveBeenCalledTimes(2));
    emit(id, { kind: 'done', content: chatJson });
    const next = chatVisionFrame(chatFrame);
    const nextId = await started(1);
    emit(id, { kind: 'done', content: chatJson }, 1);
    emit(nextId, { kind: 'done', content: '{"reply":"ok","detections":[]}' }, 1);
    await expect(next).resolves.toEqual({ reply: 'ok', detections: [] });
  });

  it('订阅等待期间取消不发送，迟到订阅立即解绑', async () => {
    const subscription = deferred<() => void>();
    const stop = vi.fn();
    vi.mocked(onEngineNotification).mockReturnValueOnce(subscription.promise);
    const controller = new AbortController();
    const result = chatVisionFrame({ ...chatFrame, signal: controller.signal });
    const rejection = expect(result).rejects.toMatchObject({ name: 'AbortError' });
    controller.abort();
    await rejection;
    subscription.resolve(stop);
    await waitFor(() => expect(stop).toHaveBeenCalledOnce());
    expect(aiChat).not.toHaveBeenCalled();
  });

  it('聊天超时取消，迟到通知和 ACK 不复活', async () => {
    vi.useFakeTimers();
    try {
      const ack = deferred<{ requestId: string }>();
      vi.mocked(aiChat).mockReturnValueOnce(ack.promise);
      const result = chatVisionFrame(chatFrame);
      const rejection = expect(result).rejects.toThrow('AI 标注超时');
      await Promise.resolve();
      const id = vi.mocked(aiChat).mock.calls[0]![0].requestId;
      await vi.advanceTimersByTimeAsync(180_000);
      await rejection;
      emit(id, { kind: 'done', content: chatJson });
      ack.resolve({ requestId: id });
      await Promise.resolve();
      expect(aiChatCancel).toHaveBeenCalledTimes(2);
      expect(stops[0]).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('annotateVisionFrame', () => {
  it('缺少模型时提示设置位置，不订阅也不发送', async () => {
    useAiModelsStore.setState({ models: [], activeId: null });
    await expect(annotateVisionFrame(frame)).rejects.toThrow('设置 → AI 模型');
    expect(onEngineNotification).not.toHaveBeenCalled();
    expect(aiChat).not.toHaveBeenCalled();
  });

  it('先订阅再发送多模态请求，只使用当前配置与给定类别，不提供设备工具', async () => {
    vi.mocked(aiChat).mockImplementation(({ requestId }) => {
      expect(handlers).toHaveLength(1);
      emit(requestId, { kind: 'done', content: json, toolCalls: [], finishReason: 'stop' });
      return Promise.resolve({ requestId });
    });
    await expect(annotateVisionFrame(frame)).resolves.toEqual([
      { class: '敌人', conf: 0.9, bbox: [80, 120, 400, 360] },
    ]);
    const params = vi.mocked(aiChat).mock.calls[0]![0];
    expect(params).toMatchObject({
      baseUrl: 'https://model.test/v1',
      apiKey: 'local-test-key',
      model: 'vision-test',
      tools: [],
      toolChoice: 'none',
    });
    expect(params.messages[1]).toEqual({
      role: 'user',
      content: [
        { type: 'text', text: 'Allowed classes: ["敌人","按钮"]' },
        { type: 'image_url', image_url: { url: frame.image } },
      ],
    });
    expect(stops[0]).toHaveBeenCalledOnce();
  });

  it('delta 拼接，但 done 完整内容不会重复拼接，忽略其他请求及通知', async () => {
    const result = annotateVisionFrame(frame);
    const id = await started();
    handlers[0]!({ method: 'other.event', params: { requestId: id, kind: 'error', error: 'ignore' } });
    emit('other-request', { kind: 'done', content: 'bad' });
    emit(id, { kind: 'delta', content: json.slice(0, 10) });
    emit(id, { kind: 'delta', content: json.slice(10) });
    emit(id, { kind: 'done', content: json });
    await expect(result).resolves.toHaveLength(1);
    expect(stops[0]).toHaveBeenCalledOnce();
  });

  it('done 不带完整内容时使用 delta，空 detections 是合法结果', async () => {
    const result = annotateVisionFrame(frame);
    const id = await started();
    emit(id, { kind: 'delta', content: '{"detections":' });
    emit(id, { kind: 'delta', content: '[]}' });
    emit(id, { kind: 'done', content: '', toolCalls: [] });
    await expect(result).resolves.toEqual([]);
  });

  it.each([
    ['不是 JSON', 'hello', '有效 JSON'],
    ['markdown', '```json\n{"detections":[]}\n```', '有效 JSON'],
    ['缺失根字段', '{}', '格式错误'],
    ['错误根类型', '[]', '格式错误'],
    ['多余根字段', '{"detections":[],"extra":true}', '格式错误'],
    ['未知标签', JSON.stringify({ detections: [{ ...detection, class: '朋友' }] }), '未知类别'],
    ['缺失字段', JSON.stringify({ detections: [{ class: '敌人', bbox: detection.bbox }] }), '格式错误'],
    ['多余字段', JSON.stringify({ detections: [{ ...detection, extra: true }] }), '格式错误'],
    ['字符串置信度', JSON.stringify({ detections: [{ ...detection, conf: '0.9' }] }), '置信度'],
    ['越界置信度', JSON.stringify({ detections: [{ ...detection, conf: 1.1 }] }), '置信度'],
    ['非有限置信度', '{"detections":[{"class":"敌人","conf":1e400,"bbox":[1,2,3,4]}]}', '置信度'],
    ['缺少坐标', JSON.stringify({ detections: [{ ...detection, bbox: [1, 2, 3] }] }), '四个有限数值'],
    ['字符串坐标', JSON.stringify({ detections: [{ ...detection, bbox: ['1', 2, 3, 4] }] }), '四个有限数值'],
    ['负坐标', JSON.stringify({ detections: [{ ...detection, bbox: [-1, 2, 3, 4] }] }), '四个有限数值'],
    ['超边界', JSON.stringify({ detections: [{ ...detection, bbox: [1, 2, 1001, 4] }] }), '四个有限数值'],
    ['非有限坐标', '{"detections":[{"class":"敌人","conf":0.9,"bbox":[0,0,1e400,4]}]}', '四个有限数值'],
    ['零面积', JSON.stringify({ detections: [{ ...detection, bbox: [1, 2, 1, 4] }] }), '面积'],
    ['负面积', JSON.stringify({ detections: [{ ...detection, bbox: [4, 5, 1, 2] }] }), '面积'],
    ['空回复', '', '有效 JSON'],
  ])('严格拒绝%s并解除订阅', async (_name, content, message) => {
    const result = annotateVisionFrame(frame);
    const rejection = expect(result).rejects.toThrow(message);
    const id = await started();
    emit(id, { kind: 'done', content });
    await rejection;
    expect(stops[0]).toHaveBeenCalledOnce();
  });

  it.each([
    { toolCalls: [{ id: 'device', type: 'function', function: { name: 'tap', arguments: '{}' } }] },
    { toolCalls: 'bad' },
    { content: { detections: [] } },
    { finishReason: 'length' },
    { kind: 'unknown' },
  ])('拒绝异常通知/工具返回 %j，绝不启动工具循环', async (payload) => {
    const result = annotateVisionFrame(frame);
    const rejection = expect(result).rejects.toThrow('AI 标注');
    const id = await started();
    emit(id, { kind: 'done', content: json, ...payload });
    await rejection;
    expect(aiChat).toHaveBeenCalledOnce();
    expect(stops[0]).toHaveBeenCalledOnce();
  });

  it('引擎失败提示原始可读错误，发送失败和订阅失败不挂起', async () => {
    const result = annotateVisionFrame(frame);
    const rejection = expect(result).rejects.toThrow('服务不可用');
    emit(await started(), { kind: 'error', error: '服务不可用' });
    await rejection;
    vi.mocked(aiChat).mockRejectedValueOnce(new Error('连接失败'));
    await expect(annotateVisionFrame(frame)).rejects.toThrow('连接失败');
    expect(stops[1]).toHaveBeenCalledOnce();
    vi.mocked(onEngineNotification).mockRejectedValueOnce(new Error('订阅失败'));
    await expect(annotateVisionFrame(frame)).rejects.toThrow('订阅失败');
    expect(aiChat).toHaveBeenCalledTimes(2);
  });

  it.each([
    { width: 0 },
    { height: Number.POSITIVE_INFINITY },
    { width: Number.NaN },
    { image: 'https://external.test/image.png' },
    { image: '' },
    { classes: [] },
    { classes: [''] },
  ])('本地输入无效不发出请求 %j', async (patch) => {
    await expect(annotateVisionFrame({ ...frame, ...patch })).rejects.toThrow('AI 标注');
    expect(aiChat).not.toHaveBeenCalled();
  });

  it('调用前取消不订阅、不发请求', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(annotateVisionFrame({ ...frame, signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(aiChat).not.toHaveBeenCalled();
    expect(onEngineNotification).not.toHaveBeenCalled();
    expect(aiChatCancel).not.toHaveBeenCalled();
  });

  it('订阅未就绪时取消立即拒绝；迟到订阅解绑且不发送', async () => {
    const subscription = deferred<() => void>();
    const stop = vi.fn();
    vi.mocked(onEngineNotification).mockReturnValueOnce(subscription.promise);
    const controller = new AbortController();
    const result = annotateVisionFrame({ ...frame, signal: controller.signal });
    const rejection = expect(result).rejects.toMatchObject({ name: 'AbortError' });
    controller.abort();
    await rejection;
    subscription.resolve(stop);
    await waitFor(() => expect(stop).toHaveBeenCalledOnce());
    expect(aiChat).not.toHaveBeenCalled();
    expect(aiChatCancel).not.toHaveBeenCalled();
  });

  it('取消进行中的请求，解除 abort/listener，过滤旧请求迟到消息和 ACK', async () => {
    const ack = deferred<{ requestId: string }>();
    vi.mocked(aiChat).mockReturnValueOnce(ack.promise);
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, 'removeEventListener');
    const oldResult = annotateVisionFrame({ ...frame, signal: controller.signal });
    const rejection = expect(oldResult).rejects.toMatchObject({ name: 'AbortError' });
    const oldId = await started();
    controller.abort();
    await rejection;
    expect(aiChatCancel).toHaveBeenCalledExactlyOnceWith(oldId);
    expect(stops[0]).toHaveBeenCalledOnce();
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
    const next = annotateVisionFrame(frame);
    const nextId = await started(1);
    expect(nextId).not.toBe(oldId);
    emit(oldId, { kind: 'done', content: 'late invalid' });
    emit(oldId, { kind: 'done', content: json }, 1);
    ack.resolve({ requestId: oldId });
    await waitFor(() => expect(aiChatCancel).toHaveBeenCalledTimes(2));
    emit(nextId, { kind: 'done', content: '{"detections":[]}' }, 1);
    await expect(next).resolves.toEqual([]);
    expect(stops[0]).toHaveBeenCalledOnce();
    expect(stops[1]).toHaveBeenCalledOnce();
  });

  it('正常完成解除 abort，之后取消与迟到错误都无副作用', async () => {
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, 'removeEventListener');
    const result = annotateVisionFrame({ ...frame, signal: controller.signal });
    const id = await started();
    emit(id, { kind: 'done', content: json });
    await result;
    controller.abort();
    emit(id, { kind: 'error', error: 'late' });
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
    expect(aiChatCancel).not.toHaveBeenCalled();
    expect(stops[0]).toHaveBeenCalledOnce();
  });

  it('超时本地结束并取消请求，迟到结果不复活', async () => {
    vi.useFakeTimers();
    try {
      const result = annotateVisionFrame(frame);
      const rejected = expect(result).rejects.toThrow('AI 标注超时');
      await Promise.resolve();
      const id = vi.mocked(aiChat).mock.calls[0]![0].requestId;
      await vi.advanceTimersByTimeAsync(180_000);
      await rejected;
      expect(aiChatCancel).toHaveBeenCalledWith(id);
      expect(stops[0]).toHaveBeenCalledOnce();
      emit(id, { kind: 'done', content: json });
    } finally {
      vi.useRealTimers();
    }
  });

  it('引擎声明 cancelled 时按取消结束，取消 RPC 失败不会覆盖取消结果', async () => {
    const result = annotateVisionFrame(frame);
    const rejection = expect(result).rejects.toMatchObject({ name: 'AbortError' });
    emit(await started(), { kind: 'done', cancelled: true, content: json });
    await rejection;
    vi.mocked(aiChatCancel).mockRejectedValue(new Error('offline'));
    const controller = new AbortController();
    const cancelled = annotateVisionFrame({ ...frame, signal: controller.signal });
    const cancelledRejection = expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
    await started(1);
    controller.abort();
    await cancelledRejection;
  });
});
