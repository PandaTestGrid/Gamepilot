/**
 * 节点参数总入口：按类型渲染对应表单（识别条件 / 动作 / 控制与限制）。
 *
 * 右侧详情和画布节点卡共用这一套字段：右栏是完整版，节点卡是 compact 版。
 * 不再有「参数 JSON」——每种节点只暴露运行时真正认识的旋钮。
 *
 * 字段分发是**注册表**：新增节点类型时在 `NODE_FIELDS_KIND` 里登记一种表单
 * （condition / action / structure），或新增一个表单组件并在这里挂上。
 */
import { type ReactNode } from 'react';

import { PolicyActionFields } from '@/features/policy/PolicyActionFields';
import { PolicyConditionFields } from '@/features/policy/PolicyConditionFields';
import { PolicyStructureFields } from '@/features/policy/PolicyStructureFields';
import type { PolicyNode } from '@/lib/policy/types';

type FieldsKind = 'condition' | 'action' | 'structure';

/** 节点类型 → 参数表单（未登记 = 该节点没有可配置参数）。 */
const NODE_FIELDS_KIND: Readonly<Record<string, FieldsKind>> = {
  compare: 'condition',
  skill: 'action',
  parallel: 'structure',
  retry: 'structure',
  timeout: 'structure',
  cooldown: 'structure',
  delay: 'structure',
  until: 'structure',
};

function policyNodeFieldsKind(type: string): FieldsKind | null {
  return NODE_FIELDS_KIND[type] ?? null;
}

export function PolicyNodeFields({
  node,
  recognizerLabels,
  onChange,
  compact = false,
}: {
  readonly node: PolicyNode;
  readonly recognizerLabels: readonly string[];
  readonly onChange: (params: Record<string, unknown>) => void;
  readonly compact?: boolean;
}): ReactNode {
  switch (policyNodeFieldsKind(node.type)) {
    case 'condition':
      return (
        <PolicyConditionFields
          params={node.params}
          onChange={onChange}
          recognizerLabels={recognizerLabels}
          nodeId={node.id}
          compact={compact}
        />
      );
    case 'action':
      return (
        <PolicyActionFields
          params={node.params}
          onChange={onChange}
          recognizerLabels={recognizerLabels}
          nodeId={node.id}
          compact={compact}
        />
      );
    case 'structure':
      return <PolicyStructureFields node={node} onChange={onChange} compact={compact} />;
    default:
      return null;
  }
}
