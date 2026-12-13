/** 工具审计记录。 */
import { beforeEach, describe, expect, it } from 'vitest';

import { useAgentAuditStore } from '@/stores/agentAudit.store';

describe('工具审计', () => {
  beforeEach(() => {
    useAgentAuditStore.setState({ entries: [] });
  });

  it('记录工具名/权限/成败/耗时，最多保留最近记录', () => {
    useAgentAuditStore.getState().record({
      tool: 'tap_screen',
      permission: 'control',
      ok: true,
      detail: '点击画面',
      durationMs: 12,
    });
    useAgentAuditStore.getState().record({
      tool: 'write_workflow',
      permission: 'control',
      ok: false,
      detail: '拒绝：需要完全权限',
      durationMs: 3,
    });

    const entries = useAgentAuditStore.getState().entries;
    expect(entries).toHaveLength(2);
    expect(entries[0]?.tool).toBe('write_workflow');
    expect(entries[0]?.ok).toBe(false);
    expect(entries[1]?.permission).toBe('control');

    useAgentAuditStore.getState().clear();
    expect(useAgentAuditStore.getState().entries).toHaveLength(0);
  });
});
