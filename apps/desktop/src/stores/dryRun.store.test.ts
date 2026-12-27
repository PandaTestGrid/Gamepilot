import { beforeEach, describe, expect, it } from 'vitest';

import { useDryRunStore } from '@/stores/dryRun.store';

beforeEach(() => {
  window.localStorage.clear();
  useDryRunStore.setState({ enabled: false, markers: {} });
});

describe('演练模式 store', () => {
  it('切换并持久化开关', () => {
    useDryRunStore.getState().toggle();
    expect(useDryRunStore.getState().enabled).toBe(true);
    expect(window.localStorage.getItem('gamepilot.ai-dry-run.v1')).toBe('1');
  });

  it('按设备记录最新落点；关闭演练清空', () => {
    useDryRunStore.getState().mark({ deviceId: 'dev-1', label: '点击', x: 0.5, y: 0.5 });
    expect(useDryRunStore.getState().markers['dev-1']).toMatchObject({ label: '点击', x: 0.5, y: 0.5 });
    useDryRunStore.getState().mark({ deviceId: 'dev-1', label: '滑动', x: 0.1, y: 0.1, x2: 0.9, y2: 0.9 });
    expect(useDryRunStore.getState().markers['dev-1']?.label).toBe('滑动');
    useDryRunStore.getState().setEnabled(false);
    expect(useDryRunStore.getState().markers).toEqual({});
  });
});
