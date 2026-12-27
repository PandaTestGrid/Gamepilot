import { describe, expect, it, vi } from 'vitest';

import { LiveInputTranscript, type LiveInputCaption } from './live-input-transcription';

const voiced = (frames: number): Float32Array => new Float32Array(320 * frames).fill(0.12);
const quiet = (frames: number): Float32Array => new Float32Array(320 * frames);

describe('双工用户实时字幕', () => {
  it('讲话时更新临时字幕，停顿后用完整片段确定最终文字', async () => {
    const updates: Array<{ id: string; text: string; final: boolean }> = [];
    const recognize = vi.fn((samples: Float32Array) => Promise.resolve(samples.length > 15_000 ? '打开背包。' : '打开背'));
    const captions = new LiveInputTranscript({ onUpdate: (caption) => updates.push(caption), recognize });

    captions.observe(quiet(10), 16_000);
    captions.observe(voiced(40), 16_000);
    await vi.waitFor(() => expect(updates.some((entry) => !entry.final && entry.text === '打开背')).toBe(true));
    const id = updates[0]!.id;
    expect(updates[0]).toEqual({ id, text: '', final: false });

    captions.observe(quiet(35), 16_000);
    await vi.waitFor(() => expect(updates.at(-1)).toEqual({ id, text: '打开背包。', final: true }));
    expect(recognize.mock.calls.at(-1)?.[0].length).toBeGreaterThan(recognize.mock.calls[0]![0].length);
    expect(updates.filter((entry) => entry.final)).toHaveLength(1);
    captions.stop();
  });

  it('识别失败时保留已显示的临时文字，不留下卡住的占位', async () => {
    const updates: Array<{ id: string; text: string; final: boolean }> = [];
    const recognize = vi.fn()
      .mockResolvedValueOnce('向前走')
      .mockRejectedValueOnce(new Error('local model unavailable'));
    const captions = new LiveInputTranscript({ onUpdate: (caption) => updates.push(caption), recognize });
    captions.observe(voiced(40), 16_000);
    await vi.waitFor(() => expect(recognize).toHaveBeenCalledTimes(1));
    captions.observe(quiet(35), 16_000);
    await vi.waitFor(() => expect(updates.at(-1)?.final).toBe(true));
    expect(updates.at(-1)).toMatchObject({ text: '向前走', final: true });
  });

  it('完整片段识别为空时不会抹掉已有字幕', async () => {
    const onUpdate = vi.fn<(caption: LiveInputCaption) => void>();
    const recognize = vi.fn().mockResolvedValueOnce('往前').mockResolvedValue('');
    const captions = new LiveInputTranscript({ onUpdate, recognize });
    captions.observe(voiced(40));
    await vi.waitFor(() => expect(onUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ text: '往前' })));
    captions.observe(quiet(40));
    await vi.waitFor(() => expect(onUpdate).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: '往前', final: true }),
    ));
  });

  it('服务端提前返回时沿用原发言位置，迟到的本地结果不能覆盖它', async () => {
    const onUpdate = vi.fn<(caption: LiveInputCaption) => void>();
    let finish!: (text: string) => void;
    const recognize = vi.fn(() => new Promise<string>((resolve) => { finish = resolve; }));
    const captions = new LiveInputTranscript({ onUpdate, recognize });
    captions.observe(voiced(40));
    await vi.waitFor(() => expect(recognize).toHaveBeenCalledOnce());
    captions.acceptProvider('打开背包');
    finish('打开');
    captions.observe(quiet(30));
    await Promise.resolve();
    expect(onUpdate).toHaveBeenCalledTimes(2);
    const finalCaption = onUpdate.mock.calls[1]?.[0];
    expect(finalCaption?.text).toBe('打开背包');
    expect(finalCaption?.final).toBe(true);
    expect(recognize).toHaveBeenCalledOnce();
  });

  it('本地已确认的发言不重复显示服务端带标点的回传', async () => {
    const onUpdate = vi.fn<(caption: LiveInputCaption) => void>();
    const captions = new LiveInputTranscript({ onUpdate, recognize: () => Promise.resolve('点一下。') });
    captions.observe(voiced(20));
    captions.observe(quiet(40));
    await vi.waitFor(() => expect(onUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ final: true })));
    captions.acceptProvider('点一下');
    expect(onUpdate).toHaveBeenCalledTimes(2);
  });

  it('结束会话后丢弃尚未返回的识别结果', async () => {
    let finish!: (text: string) => void;
    const pending = new Promise<string>((resolve) => { finish = resolve; });
    const updates: Array<{ id: string; text: string; final: boolean }> = [];
    const captions = new LiveInputTranscript({ onUpdate: (caption) => updates.push(caption), recognize: () => pending });
    captions.observe(voiced(35), 16_000);
    captions.stop();
    finish('旧会话');
    await Promise.resolve();
    await Promise.resolve();
    expect(updates).toHaveLength(1);
    expect(updates[0]?.text).toBe('');
  });

  it('环境声或短噪声识别为空的占位会移除，不产生用户发言', async () => {
    const onUpdate = vi.fn<(caption: LiveInputCaption) => void>();
    const recognize = vi.fn().mockResolvedValue('');
    const captions = new LiveInputTranscript({ onUpdate, recognize });
    captions.observe(voiced(40));
    await vi.waitFor(() => expect(recognize).toHaveBeenCalledOnce());
    captions.observe(quiet(40));
    await vi.waitFor(() => expect(recognize).toHaveBeenCalledTimes(2));
    expect(onUpdate).toHaveBeenCalledTimes(2);
    expect(onUpdate.mock.calls.every(([caption]) => caption.text === '')).toBe(true);
    expect(onUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ text: '', final: true }));
    captions.stop();
  });
});
