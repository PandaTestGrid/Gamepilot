/** 操作模型启停：停止要立刻生效，不等在途的推理返回。 */
import { beforeEach, describe, expect, it } from 'vitest';

import { pauseActionModel, resumeActionModel, stopActionModel } from '@/lib/ai/action-runner';
import { useActionModelStore } from '@/stores/actionModel.store';

describe('操作模型启停', () => {
  beforeEach(() => {
    useActionModelStore.setState({ running: true, paused: false, error: null });
  });

  it('停止立刻把 running 置为 false（不等在途动作/推理返回）', () => {
    stopActionModel();
    expect(useActionModelStore.getState().running).toBe(false);
  });

  it('暂停/继续切换 paused，且不结束运行', () => {
    pauseActionModel();
    expect(useActionModelStore.getState().paused).toBe(true);
    expect(useActionModelStore.getState().running).toBe(true);
    resumeActionModel();
    expect(useActionModelStore.getState().paused).toBe(false);
  });
});
