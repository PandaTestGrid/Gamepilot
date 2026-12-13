import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { annotateVisionFrame, chatVisionFrame } from '@/lib/ai/vision-annotation';
import { useVisionAnnotation } from './use-vision-annotation';
import type { Snapshot } from './types';

vi.mock('@/lib/ai/vision-annotation', () => ({ annotateVisionFrame: vi.fn(), chatVisionFrame: vi.fn() }));
const original: Snapshot = { url: 'data:image/jpeg;base64,YQ==', width: 100, height: 80 };
const dets = [{ class: '敌人', conf: 0.9, bbox: [10, 10, 30, 40] as [number, number, number, number] }];
const publish = vi.fn();
const freeze = vi.fn();
const onError = vi.fn();
function setup() {
  return renderHook(
    ({ snapshot, deviceId = 'd' }: { snapshot: Snapshot | null; deviceId?: string }) =>
      useVisionAnnotation({
        deviceId,
        open: true,
        snapshot,
        classes: ['敌人'],
        blocked: false,
        freeze,
        publish,
        onError,
      }),
    { initialProps: { snapshot: original, deviceId: 'd' } },
  );
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(annotateVisionFrame).mockResolvedValue(dets);
});

it('流式文字可见但未验证框不发布，停止保留部分回复并忽略迟到结果', async () => {
  let finish!: (value: Awaited<ReturnType<typeof chatVisionFrame>>) => void;
  vi.mocked(chatVisionFrame).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const { result } = setup();
  let work!: Promise<void>;
  act(() => { work = result.current.send('标出敌人'); });
  act(() => { vi.mocked(chatVisionFrame).mock.lastCall?.[0].onReply?.('已找到'); });
  expect(result.current.messages.at(-1)).toMatchObject({ content: '已找到', status: 'streaming' });
  expect(publish).not.toHaveBeenCalled();
  act(() => result.current.stop());
  expect(result.current.messages.at(-1)).toMatchObject({ content: '已找到', status: 'stopped' });
  await act(async () => { finish({ reply: '完成', detections: dets }); await work; });
  expect(publish).not.toHaveBeenCalled();
});

it('失败后重试同一画面，成功后只有一条完整回复', async () => {
  vi.mocked(chatVisionFrame).mockRejectedValueOnce(new Error('网络错误')).mockResolvedValueOnce({ reply: '完成', detections: dets });
  const { result } = setup();
  await act(async () => { await result.current.send('标出敌人'); });
  expect(result.current.error).toBe('网络错误');
  await act(async () => { await result.current.retry(); });
  expect(result.current.error).toBeNull();
  expect(publish).toHaveBeenCalledOnce();
  expect(result.current.messages.at(-1)).toEqual({ role: 'assistant', content: '完成' });
  expect(result.current.messages.filter((message) => message.role === 'user')).toHaveLength(1);
});

it('冻结准确当前帧并发布候选，不直接采纳为训练标注', async () => {
  const { result } = setup();
  await act(async () => {
    await result.current.run();
  });
  expect(freeze).toHaveBeenCalledWith(original);
  expect(annotateVisionFrame).toHaveBeenCalledWith(
    expect.objectContaining({ image: original.url, width: 100, height: 80, classes: ['敌人'] }),
  );
  expect(publish).toHaveBeenCalledWith(expect.objectContaining({ image: original.url, dets }));
  expect(publish.mock.lastCall?.[0]).not.toHaveProperty('recordingId');
  expect(result.current.busy).toBe(false);
});

it('录像当前帧保留来源，不重新抓实时画面', async () => {
  const { result, rerender } = setup();
  const recorded = { ...original, recordingId: 'rec', frameIndex: 12 };
  rerender({ snapshot: recorded, deviceId: 'd' });
  await act(async () => {
    await result.current.run();
  });
  expect(publish).toHaveBeenCalledWith(expect.objectContaining({ recordingId: 'rec', index: 12 }));
});

it.each(['stop', 'device', 'unmount'])('%s 后忽略迟到结果并中止请求', async (action) => {
  let resolve!: (value: typeof dets) => void;
  vi.mocked(annotateVisionFrame).mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const { result, rerender, unmount } = setup();
  let work!: Promise<void>;
  act(() => {
    work = result.current.run();
  });
  const signal = vi.mocked(annotateVisionFrame).mock.lastCall?.[0].signal;
  expect(result.current.busy).toBe(true);
  if (action === 'stop') act(() => result.current.stop());
  else if (action === 'seek')
    rerender({ snapshot: { ...original, url: 'data:image/jpeg;base64,Yg==' }, deviceId: 'd' });
  else if (action === 'device') rerender({ snapshot: original, deviceId: 'new' });
  else unmount();
  expect(signal?.aborted).toBe(true);
  await act(async () => {
    resolve(dets);
    await work;
  });
  expect(publish).not.toHaveBeenCalled();
});

it('推理中浏览其他图片不取消，回复保留且结果仍绑定原帧', async () => {
  let resolve!: (value: { reply: string; detections: typeof dets }) => void;
  vi.mocked(chatVisionFrame).mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const { result, rerender } = setup();
  const a = { ...original, recordingId: 'r', frameIndex: 1 };
  rerender({ snapshot: a, deviceId: 'd' });
  let work!: Promise<void>;
  act(() => {
    work = result.current.send('标出敌人');
  });
  const signal = vi.mocked(chatVisionFrame).mock.lastCall?.[0].signal;
  rerender({ snapshot: { ...a, url: 'data:image/jpeg;base64,Yg==', frameIndex: 2 }, deviceId: 'd' });
  expect(signal?.aborted).toBe(false);
  expect(result.current.busy).toBe(true);
  expect(result.current.messages[0]?.content).toBe('标出敌人');
  await act(async () => {
    resolve({ reply: '已标出', detections: dets });
    await work;
  });
  expect(result.current.messages.at(-1)?.content).toBe('已标出');
  expect(publish).toHaveBeenCalledWith(
    expect.objectContaining({ recordingId: 'r', index: 1, image: original.url }),
  );
  expect(freeze).toHaveBeenCalledTimes(1);
});

it('自然语言多轮传历史，完整更新候选，切帧不串对话', async () => {
  vi.mocked(chatVisionFrame)
    .mockResolvedValueOnce({ reply: '已标出敌人', detections: dets })
    .mockResolvedValueOnce({ reply: '已移除', detections: [] });
  const { result, rerender } = setup();
  await act(async () => {
    await result.current.send('标出敌人');
  });
  expect(annotateVisionFrame).not.toHaveBeenCalled();
  expect(result.current.messages).toEqual([
    { role: 'user', content: '标出敌人' },
    { role: 'assistant', content: '已标出敌人' },
  ]);
  await act(async () => {
    await result.current.send('移除所有框');
  });
  expect(chatVisionFrame).toHaveBeenLastCalledWith(
    expect.objectContaining({
      instruction: '移除所有框',
      history: [
        { role: 'user', content: '标出敌人' },
        { role: 'assistant', content: '已标出敌人' },
      ],
    }),
  );
  expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ dets: [] }));
  rerender({ snapshot: { ...original, url: 'data:image/jpeg;base64,Yg==' }, deviceId: 'd' });
  expect(result.current.messages).toHaveLength(4);
});

it('同录像切图持续同一对话，其他录像隔离', async () => {
  vi.mocked(chatVisionFrame).mockResolvedValue({ reply: '完成', detections: dets });
  const { result, rerender } = setup();
  const a = { ...original, recordingId: 'rec', frameIndex: 1 };
  const b = { ...original, recordingId: 'rec', frameIndex: 2 };
  rerender({ snapshot: a, deviceId: 'd' });
  await act(async () => {
    await result.current.send('标A');
  });
  rerender({ snapshot: b, deviceId: 'd' });
  expect(result.current.messages).toHaveLength(2);
  await act(async () => {
    await result.current.send('标B');
  });
  rerender({ snapshot: { ...a, url: 'data:image/jpeg;base64,Yw==' }, deviceId: 'd' });
  expect(result.current.messages[0]?.content).toBe('标A');
  await act(async () => {
    await result.current.send('改A');
  });
  expect(chatVisionFrame).toHaveBeenLastCalledWith(
    expect.objectContaining({
      history: [
        { role: 'user', content: '标A', frameIndex: 1 },
        { role: 'assistant', content: '完成', frameIndex: 1 },
        { role: 'user', content: '标B', frameIndex: 2 },
        { role: 'assistant', content: '完成', frameIndex: 2 },
      ],
    }),
  );
});

it('新建当前会话不删除标注，下一条请求不带旧聊天', async () => {
  vi.mocked(chatVisionFrame).mockResolvedValue({ reply: '完成', detections: dets });
  const { result } = setup();
  await act(async () => {
    await result.current.send('第一次');
  });
  publish.mockClear();
  act(() => result.current.newSession());
  expect(result.current.messages).toEqual([]);
  expect(publish).not.toHaveBeenCalled();
  await act(async () => {
    await result.current.send('新会话');
  });
  expect(chatVisionFrame).toHaveBeenLastCalledWith(
    expect.objectContaining({ instruction: '新会话', history: [] }),
  );
});

it('不确定时提出问题不替换候选，目标持续至新会话', async () => {
  vi.mocked(chatVisionFrame).mockResolvedValueOnce({
    reply: '你指的是左边还是右边的人？',
    detections: [],
    needsClarification: true,
  });
  const { result } = setup();
  await act(async () => {
    await result.current.send('标出目标人物');
  });
  expect(result.current.awaitingAnswer).toBe(true);
  expect(result.current.goal).toBe('标出目标人物');
  expect(publish).not.toHaveBeenCalled();
  expect(result.current.messages.at(-1)?.content).toContain('左边还是右边');
  vi.mocked(chatVisionFrame).mockResolvedValueOnce({ reply: '已标出左边人物', detections: dets });
  await act(async () => {
    await result.current.send('左边');
  });
  expect(result.current.awaitingAnswer).toBe(false);
  expect(result.current.goal).toBe('标出目标人物');
  expect(publish).toHaveBeenCalledOnce();
  act(() => result.current.newSession());
  expect(result.current.goal).toBe('');
});

it('推理失败显式显示错误并允许重试', async () => {
  vi.mocked(annotateVisionFrame).mockRejectedValueOnce(new Error('模型不支持图像'));
  const { result } = setup();
  await act(async () => {
    await result.current.run();
  });
  expect(onError).toHaveBeenCalledWith('模型不支持图像');
  expect(result.current.busy).toBe(false);
  expect(publish).not.toHaveBeenCalled();
  await act(async () => {
    await result.current.run();
  });
  expect(publish).toHaveBeenCalledOnce();
});
