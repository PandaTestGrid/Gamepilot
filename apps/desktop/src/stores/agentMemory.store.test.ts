/** Agent 记忆与评测记录。 */
import { beforeEach, describe, expect, it } from 'vitest';

import { useAgentMemoryStore } from '@/stores/agentMemory.store';

describe('Agent 记忆', () => {
  beforeEach(() => {
    useAgentMemoryStore.setState({ notes: [], evaluations: [] });
  });

  it('remember 覆盖同 key，recall 支持关键词', () => {
    const store = useAgentMemoryStore.getState();
    store.remember('挑战按钮', '在屏幕右下 (0.82,0.91)');
    store.remember('BOSS 机制', '红光时向左闪避');
    store.remember('挑战按钮', '改成 (0.80,0.90)');

    const all = useAgentMemoryStore.getState().notes;
    expect(all).toHaveLength(2);
    expect(useAgentMemoryStore.getState().recall('闪避')[0]?.key).toBe('BOSS 机制');
    expect(useAgentMemoryStore.getState().recall('挑战')[0]?.value).toContain('0.80');

    useAgentMemoryStore.getState().forget('挑战按钮');
    expect(useAgentMemoryStore.getState().notes).toHaveLength(1);
  });

  it('评测记录保存成功率和平均耗时', () => {
    useAgentMemoryStore.getState().addEvaluation({
      workflowRoot: '',
      runs: 3,
      success: 2,
      avgMs: 1200,
      results: [
        { ok: true, ms: 1000, steps: 4, error: '' },
        { ok: false, ms: 1600, steps: 2, error: '等待识别器超时' },
        { ok: true, ms: 1000, steps: 4, error: '' },
      ],
    });
    const evals = useAgentMemoryStore.getState().evaluations;
    expect(evals).toHaveLength(1);
    expect(evals[0]?.success).toBe(2);
    expect(evals[0]?.avgMs).toBe(1200);
  });
});
