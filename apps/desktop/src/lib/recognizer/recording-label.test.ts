import { describe, expect, it } from 'vitest';
import { recordingTimeLabel, uniqueRecordingLabel } from './recording-label';

it('使用本地时分秒六位数字，并避免同秒或跨天重名', () => {
  const now = new Date(2026, 10, 21, 10, 51, 5, 7);
  const label = recordingTimeLabel(['region_3'], now);
  expect(label).toBe('105105');
  expect(recordingTimeLabel([label], new Date(2026, 10, 22, 10, 51, 5))).toBe(`${label}2`);
  expect(recordingTimeLabel([label], now)).toBe(`${label}2`);
  expect(recordingTimeLabel([label, `${label}2`], now)).toBe(`${label}3`);
  expect(label).toMatch(/^\d+$/);
  expect(label).not.toMatch(/[\\/:*?"<>|]/);
});

describe('节点录制素材名称隔离', () => {
  it('保留新名称，不复用已存在的素材名称', () => {
    expect(uniqueRecordingLabel('新截图', ['工作台'])).toBe('新截图');
    expect(uniqueRecordingLabel('工作台', ['工作台'])).toBe('工作台_2');
  });
  it('跳过已有后缀，避免再次覆盖旧截图', () => {
    expect(uniqueRecordingLabel('工作台', ['工作台', '工作台_2', '工作台_3'])).toBe('工作台_4');
  });
  it('处理首尾空格和引擎名称长度限制', () => {
    expect(uniqueRecordingLabel(' 工作台 ', ['工作台'])).toBe('工作台_2');
    const name = 'a'.repeat(48);
    const next = uniqueRecordingLabel(name, [name]);
    expect(next).toHaveLength(48);
    expect(next).not.toBe(name);
    expect(uniqueRecordingLabel(name, [name, next])).not.toBe(next);
  });
});
