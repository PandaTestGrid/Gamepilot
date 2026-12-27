import type { ReactNode } from 'react';
import type { PluginDraftSpec } from '@/lib/ai/plugin-authoring-spec';
import { Textarea } from '@/ui/controls';

const codeClass = 'block min-h-20 w-full resize-y p-2 font-mono';

export function AiPluginDraftEditor({
  spec,
  onChange,
}: {
  readonly spec: PluginDraftSpec;
  readonly onChange: (spec: PluginDraftSpec) => void;
}): ReactNode {
  return (
    <details className="border-y border-line">
      <summary className="cursor-pointer py-1 text-badge text-dim hover:text-fg focus-visible:outline-1 focus-visible:outline-brand">查看或编辑实现</summary>
      <div className="space-y-2 py-2">
        <label className="block space-y-1">
          <span className="text-dim">面板渲染 · Python</span>
          <Textarea className={codeClass} spellCheck={false} maxLength={50000}
            value={spec.view.render} onChange={(event) => onChange({ ...spec, view: { ...spec.view, render: event.target.value } })} />
        </label>
        <label className="block space-y-1">
          <span className="text-dim">面板交互 · Python</span>
          <Textarea className={codeClass} spellCheck={false} maxLength={50000}
            value={spec.view.action ?? ''} onChange={(event) => onChange({ ...spec, view: { ...spec.view, action: event.target.value } })} />
        </label>
        {spec.commands.map((command) => (
          <label key={command.id} className="block space-y-1">
            <span className="text-dim">{command.title} · {command.id}</span>
            <Textarea className={codeClass} spellCheck={false} maxLength={50000} value={command.code}
              onChange={(event) => onChange({
                ...spec,
                commands: spec.commands.map((item) => item.id === command.id ? { ...item, code: event.target.value } : item),
              })} />
          </label>
        ))}
      </div>
    </details>
  );
}
