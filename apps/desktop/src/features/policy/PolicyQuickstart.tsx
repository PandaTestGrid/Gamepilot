import { type ReactNode } from 'react';

import type { PolicyTemplate } from '@/lib/policy/policy-meta';

const TEMPLATES: readonly { id: PolicyTemplate; label: string; hint: string }[] = [
  { id: 'combat', label: '识别后处理', hint: '识别到危险提示时点击闪避，否则点击攻击' },
  { id: 'sequence', label: '顺序流程', hint: '先识别到画面再执行动作' },
];

export function PolicyQuickstart({
  onSelect,
  disabled = false,
}: {
  onSelect: (template: PolicyTemplate) => void;
  disabled?: boolean;
}): ReactNode {
  return (
    <div
      className="flex shrink-0 items-center gap-2 border-b border-line bg-raised/30 px-2 py-1.5"
      data-testid="policy-quickstart"
    >
      <span className="text-badge font-medium text-fg">从模板开始</span>
      {TEMPLATES.map((template) => (
        <button
          key={template.id}
          type="button"
          disabled={disabled}
          title={template.hint}
          onClick={() => onSelect(template.id)}
          className="rounded-sm border border-line bg-canvas px-2 py-1 text-badge text-dim hover:border-brand/50 hover:text-fg disabled:cursor-not-allowed disabled:opacity-40"
        >
          {template.label}
        </button>
      ))}
    </div>
  );
}
