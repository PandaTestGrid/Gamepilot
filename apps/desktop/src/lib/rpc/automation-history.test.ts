import { describe, expect, it, vi } from 'vitest';
import { automationHistoryAppend, automationHistoryRecall } from './automation-history';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('./transport', () => ({ rpc }));

describe('automation history RPC', () => {
  it('发送 append 与 recall 的精确参数', async () => {
    rpc.mockResolvedValue({ appended: 1, lastId: 2 });
    const events = [{ kind: 'fast_user', text: '打开设置', ts: 1000, frames: [{ dataUrl: 'data:image/jpeg;base64,AA==', index: 3, ts: 1.2 }] }];
    await expect(automationHistoryAppend('http-1', events)).resolves.toEqual({ appended: 1, lastId: 2 });
    expect(rpc).toHaveBeenCalledWith('automation.history.append', { sessionId: 'http-1', events });
    rpc.mockResolvedValue({ events: [], frames: [], text: '' });
    await expect(automationHistoryRecall('http-1', { fromSeq: 2, toSeq: 4, keyword: '设置' })).resolves.toEqual({ events: [], frames: [], text: '' });
    expect(rpc).toHaveBeenLastCalledWith('automation.history.recall', { sessionId: 'http-1', query: { fromSeq: 2, toSeq: 4, keyword: '设置' } });
  });
});
