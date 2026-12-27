import { describe, expect, it } from 'vitest';

import { assessToolRisk } from '@/lib/ai/tool-risk';

describe('AI 工具风险判定', () => {
  it('覆盖工作流、改键位、后台任务需要确认', () => {
    for (const name of ['write_workflow', 'configure_keyboard_mapping', 'run_background_task']) {
      expect(assessToolRisk(name, '{}').confirm).toBe(true);
    }
    expect(assessToolRisk('write_workflow', '{}').reason).toContain('工作流');
  });

  it('安装可执行插件必须确认并显示插件名', () => {
    const risk = assessToolRisk('create_plugin', '{"name":"红点统计"}');
    expect(risk.confirm).toBe(true);
    expect(risk.reason).toContain('红点统计');
    expect(risk.reason).toContain('可执行插件');
  });

  it('只读/普通设备控制工具不需要确认', () => {
    for (const name of ['read_workflow', 'tap_screen', 'read_run_status', 'capture_screen']) {
      expect(assessToolRisk(name, '{}')).toEqual({ confirm: false, reason: '' });
    }
  });
});
