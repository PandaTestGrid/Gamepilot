import { describe, expect, it, vi } from 'vitest';
import { HistoryArchive } from './history-archive';
import { parseHistoryRecallQuery } from './history-query';
import type { AutomationHistoryEventInput, AutomationHistoryRecallQuery, AutomationHistoryRecallResult } from '@/lib/rpc';

function deferred<T>() { let resolve!: (value: T) => void; let reject!: (error: Error) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
const event = (text: string): AutomationHistoryEventInput => ({ kind: 'fast_user', text });

describe('历史回看查询解析', () => {
  it('解析时间、轮次、帧号及关键词', () => {
    const now = 1_000_000;
    expect(parseHistoryRecallQuery('last 5m', now)).toEqual({ fromTs: now - 300_000 });
    expect(parseHistoryRecallQuery('recall_history last 30s "蓝牙"', now)).toEqual({ fromTs: now - 30_000, keyword: '蓝牙' });
    expect(parseHistoryRecallQuery('turns 1-3')).toEqual({ fromTurn: 1, toTurn: 3 });
    expect(parseHistoryRecallQuery('seq 2-8 "设置"')).toEqual({ fromSeq: 2, toSeq: 8, keyword: '设置' });
    expect(parseHistoryRecallQuery({ fromTs: 10, toTs: 20, limit: 10, maxFrames: 2, keyword: ' x ' }))
      .toEqual({ fromTs: 10, toTs: 20, limit: 10, maxFrames: 2, keyword: 'x' });
  });
  it('拒绝空查询、倒置范围、越界与未知指令', () => {
    for (const raw of ['', 'select * from history', 'last 0m', 'last 999h', 'turns 3-1', 'seq 1-2 extra', 'turns 1-2 "unterminated']) {
      expect(() => parseHistoryRecallQuery(raw)).toThrow();
    }
    expect(() => parseHistoryRecallQuery({ fromTs: 10, toTs: 5 })).toThrow('倒置');
    expect(() => parseHistoryRecallQuery({ fromSeq: 3, toSeq: 1 })).toThrow('倒置');
    expect(() => parseHistoryRecallQuery({ limit: 0 })).toThrow();
    expect(() => parseHistoryRecallQuery({ limit: 201 })).toThrow();
    expect(() => parseHistoryRecallQuery({ maxFrames: 65 })).toThrow();
    expect(() => parseHistoryRecallQuery({ fromSeq: 1.5 })).toThrow();
    expect(() => parseHistoryRecallQuery({ keyword: 'x'.repeat(201) })).toThrow();
  });
});

describe('持久历史归档队列', () => {
  it('按顺序异步写入，flush 等待全部完成', async () => {
    const calls: Array<{ session: string; events: readonly AutomationHistoryEventInput[] }> = [];
    const first = deferred<{ appended: number; lastId: number }>();
    const append = vi.fn((session: string, events: readonly AutomationHistoryEventInput[]) => {
      calls.push({ session, events });
      return calls.length === 1 ? first.promise : Promise.resolve({ appended: 1, lastId: calls.length });
    });
    const archive = new HistoryArchive('http-1', { append });
    archive.append(event('一'));
    archive.append(event('二'));
    archive.append(event('三'));
    await Promise.resolve();
    expect(calls).toHaveLength(1);
    first.resolve({ appended: 1, lastId: 1 });
    await archive.flush();
    expect(calls.map((item) => item.session)).toEqual(['http-1', 'http-1', 'http-1']);
    expect(calls.map((item) => item.events[0]?.text)).toEqual(['一', '二', '三']);
    expect(archive.degraded).toBe(false);
  });

  it('引擎不可用时静默降级，不抛错、不阻塞主流程，后续事件丢弃', async () => {
    const append = vi.fn(() => Promise.reject(new Error('旧引擎没有历史方法')));
    const archive = new HistoryArchive('http-2', { append });
    expect(() => { archive.append(event('一')); archive.append(event('二')); }).not.toThrow();
    await expect(archive.flush()).resolves.toBeUndefined();
    expect(append).toHaveBeenCalledTimes(1);
    expect(archive.degraded).toBe(true);
    expect(archive.dropped).toBe(1);
  });

  it('队列上限内不丢事件；关闭后忽略新事件但会等已入队写入', async () => {
    const pending = deferred<{ appended: number; lastId: number }>();
    const append = vi.fn(() => pending.promise);
    const archive = new HistoryArchive('http-3', { append });
    archive.append(event('一'));
    const closing = archive.close();
    archive.append(event('二'));
    pending.resolve({ appended: 1, lastId: 1 });
    await closing;
    expect(append).toHaveBeenCalledTimes(1);
    expect(archive.degraded).toBe(false);
  });

  it('recall 解析字符串查询并透传 sessionId，RPC 错误向上抛出供内存回退', async () => {
    const recall = vi.fn<(session: string, query: AutomationHistoryRecallQuery) => Promise<AutomationHistoryRecallResult>>()
      .mockResolvedValue({ events: [], frames: [{ dataUrl: 'data:image/jpeg;base64,AA==', index: 7, ts: 77 }], text: 'line' });
    const archive = new HistoryArchive('http-4', { append: vi.fn(() => Promise.resolve({ appended: 1, lastId: 1 })), recall, now: () => 1_000_000 });
    await expect(archive.recall('last 5m')).resolves.toEqual({ frames: [{ dataUrl: 'data:image/jpeg;base64,AA==', index: 7, ts: 77 }], text: 'line' });
    expect(recall).toHaveBeenCalledWith('http-4', { fromTs: 700_000 });
    recall.mockRejectedValueOnce(new Error('历史读取失败'));
    await expect(archive.recall({ fromSeq: 2, toSeq: 5 })).rejects.toThrow('历史读取失败');
  });
});
