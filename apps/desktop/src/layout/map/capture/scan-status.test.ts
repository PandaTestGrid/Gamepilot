import { describe, expect, it } from 'vitest';
import { scanStatusLabel } from './scan-status';
import type { NavScanStatus } from '@/lib/rpc/nav';

const status: NavScanStatus = { scanId: 's', active: true, frames: 12, placed: 1, width: 100, height: 100, preview: 'png', previewWidth: 100, previewHeight: 100, elapsedMs: 1000, error: null };
describe('capture matching status', () => {
  it('distinguishes active matching from waiting for preview presentation', () => {
    expect(scanStatusLabel({ ...status, state: 'matching' })).toBe('正在匹配');
    expect(scanStatusLabel({ ...status, state: 'waiting-display' })).toBe('等待画面显示');
  });
  it('reports bounded buffer overflow distinctly from capture failure', () => {
    expect(scanStatusLabel({ ...status, state: 'buffer-overflow', active: false, sourceState: 'error', bufferDropped: 1 })).toBe('采集缓存已满');
  });
  it('shows blank content as waiting, not a user movement error', () => {
    expect(scanStatusLabel({ ...status, lastOutcome: 'waiting-content' })).toBe('等待可定位内容');
  });
  it('does not blame movement size for an unaligned frame', () => {
    expect(scanStatusLabel({ ...status, lastOutcome: 'unaligned' })).toBe('等待重新对齐');
  });
});
