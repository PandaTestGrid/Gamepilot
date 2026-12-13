/**
 * 工作流类型（纯常量与收窄）：新建表单的选项、行上的标签、主编辑区按类型打开对应编辑器都靠它。
 *
 * 重点钉住两件事：
 *   1. 文案只有「状态机 / 行为树 / AI」，顺序与默认值（状态机）不变；
 *   2. 引擎返回的脏数据（缺失 / 非法 / 大小写不对）一律按 `'flow'` 兜底，不抛也不返回 undefined。
 */
import { describe, expect, it } from 'vitest';

import { isWorkflowType, WORKFLOW_TYPE_LABELS, WORKFLOW_TYPES, workflowTypeOf } from '@/lib/workflow/workflow-type';

describe('工作流类型', () => {
  it('三个类型按「状态机 → 行为树 → AI」排列，文案只有类型名', () => {
    expect(WORKFLOW_TYPES).toEqual(['flow', 'policy', 'jev']);
    expect(WORKFLOW_TYPES.map((type) => WORKFLOW_TYPE_LABELS[type])).toEqual(['状态机', '行为树', 'AI']);
  });

  it('isWorkflowType：只认三个契约值', () => {
    expect(isWorkflowType('policy')).toBe(true);
    expect(isWorkflowType('jev')).toBe(true);
    expect(isWorkflowType('flow')).toBe(true);
    for (const dirty of ['', 'Policy', 'WORKFLOW', 'behaviour', 0, null, undefined, {}, []]) {
      expect(isWorkflowType(dirty)).toBe(false);
    }
  });

  it('workflowTypeOf：缺失或非法一律按 flow 兜底（老引擎没有 type 字段）', () => {
    expect(workflowTypeOf('policy')).toBe('policy');
    expect(workflowTypeOf('jev')).toBe('jev');
    expect(workflowTypeOf('flow')).toBe('flow');
    for (const dirty of [undefined, null, '', 'Policy', 'unknown', 1, {}, []]) {
      expect(workflowTypeOf(dirty)).toBe('flow');
    }
  });
});
