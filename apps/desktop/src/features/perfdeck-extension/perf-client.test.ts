import { describe, expect, it, vi } from 'vitest';
import * as api from './perf-client';

function sdkWith(result: unknown) {
  const invoke = vi.fn(() => Promise.resolve(result));
  return { invoke };
}

describe('perf-client', () => {
  it('recognizes stale-engine errors so the panel can offer a restart', () => {
    expect(api.isStaleEngineError('不支持的参数: platform')).toBe(true);
    expect(api.isStaleEngineError('扩展未提供此宿主方法')).toBe(true);
    expect(api.isStaleEngineError('设备未连接')).toBe(false);
  });

  it('maps device responses and validates required ids', async () => {
    const sdk = sdkWith({
      devices: [{ id: 'R5GL', platform: 'android', name: 'SM-S9480', model: 'SM-S9480', brand: 'samsung', wifi: true, aliases: ['10.0.0.2:5555'] }],
    });
    await expect(api.readDevices(sdk)).resolves.toEqual([
      { id: 'R5GL', platform: 'android', name: 'SM-S9480', model: 'SM-S9480', brand: 'samsung', wifi: true, aliases: ['10.0.0.2:5555'] },
    ]);
    expect(sdk.invoke).toHaveBeenCalledWith('perf.devices', {});

    const broken = sdkWith({ devices: [{ platform: 'android' }] });
    await expect(api.readDevices(broken)).rejects.toThrow('设备响应缺少 id');
  });

  it('starts a session and maps jobs', async () => {
    const sdk = sdkWith({ jobId: 'job-1', sessionId: 'sess-1' });
    await expect(
      api.startSession(sdk, { deviceId: 'd', platform: 'android', package: 'com.x', mode: 'wifi', metrics: ['fps'] }),
    ).resolves.toEqual({ jobId: 'job-1', sessionId: 'sess-1' });

    const job = await api.readJob(sdkWith({
      id: 'job-1', kind: 'start', state: 'running', stage: '初始化', progress: 20,
    }), 'job-1');
    expect(job.state).toBe('running');
    expect(job.progress).toBe(20);
  });

  it('rejects unknown job states instead of silently defaulting', async () => {
    await expect(
      api.readJob(sdkWith({ id: 'j', kind: 'start', state: 'weird', stage: '', progress: 0 }), 'j'),
    ).rejects.toThrow('任务状态未知');
  });

  it('parses polls and screenshots, ignoring malformed values', async () => {
    const sdk = sdkWith({
      cursor: 3,
      running: true,
      state: 'running',
      samples: [
        { key: 'fps', ts: 10, value: 59.8 },
        { key: 'jank', ts: 10, value: null },
        { key: 'bad', ts: 10, value: 'x' },
      ],
      screenshots: [{ ts: 9, shotId: '9' }],
    });
    const poll = await api.pollSamples(sdk, 's', 0);
    expect(poll.cursor).toBe(3);
    expect(poll.samples).toHaveLength(3);
    expect(poll.samples[1]?.value).toBeNull();
    expect(poll.samples[2]?.value).toBeNull();
    expect(poll.screenshots).toEqual([{ ts: 9, shotId: '9' }]);
  });

  it('exports into a directory and returns the produced paths', async () => {
    const sdk = sdkWith({ csvPath: '/tmp/a.csv', zipPath: null });
    await expect(api.exportSession(sdk, 's', '/tmp')).resolves.toEqual({
      csvPath: '/tmp/a.csv',
      zipPath: undefined,
      csvDir: undefined,
    });
    expect(sdk.invoke).toHaveBeenCalledWith('perf.export', { sessionId: 's', dir: '/tmp' });
  });
});
