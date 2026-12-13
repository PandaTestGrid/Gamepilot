/**
 * 内联命名表单：新建 / 重命名 / 复制工作流共用（**新建也必须输名字**，v4 不许"点一下直接建"）。
 *
 * 为什么不用 原生 prompt：Tauri 的 WebView 里它是被禁的（点了没反应最难查），
 * 而且统一在这里做校验，错误信息能贴在输入框下面。
 */
import { type ReactNode, useId, useState } from 'react';

import { WorkflowTypeIcon } from '@/layout/shell/WorkflowTypeIcon';
import { WORKFLOW_TYPE_HINTS, WORKFLOW_TYPE_LABELS, WORKFLOW_TYPES, type WorkflowType } from '@/lib/workflow/workflow-type';
import { workflowNameError } from '@/lib/workflow/workflow-name';
import { cn } from '@/lib/utils';

export function WorkflowNameForm({
  title,
  initial = '',
  initialDescription = '',
  showDescription = false,
  showType = false,
  initialType = 'flow',
  submitLabel,
  onSubmit,
  onCancel,
}: {
  title: string;
  initial?: string;
  initialDescription?: string;
  /** 新建工作流时可填备注（写入 graph.defaults.workflow_note） */
  showDescription?: boolean;
  /** 新建工作流时选类型（行为树 / Jev / 流程）；改名、复制等不显示，行为不变 */
  showType?: boolean;
  /** 类型默认选「流程」（flow） */
  initialType?: WorkflowType;
  submitLabel: string;
  onSubmit: (name: string, description?: string, type?: WorkflowType) => void;
  onCancel: () => void;
}): ReactNode {
  const [name, setName] = useState(initial);
  const [description, setDescription] = useState(initialDescription);
  const [type, setType] = useState<WorkflowType>(initialType);
  /** 还没动手时不要把「名字不能为空」贴在一个空表单上（那是报错，不是提示）。 */
  const [touched, setTouched] = useState(false);
  const problem = workflowNameError(name);
  const typeLabelId = useId();
  const visibleProblem = touched && problem ? problem : '';

  const submit = (): void => {
    setTouched(true);
    if (!problem) {
      onSubmit(name.trim(), showDescription ? description.trim() : undefined, showType ? type : undefined);
    }
  };

  return (
    <form
      className="flex flex-col gap-1 border-b border-line bg-raised px-2 py-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <div className="text-badge text-dim">{title}</div>
      {showType && (
        <div className="flex flex-col gap-1">
          <span id={typeLabelId} className="text-[10px] text-faint">
            类型
          </span>
          <div role="radiogroup" aria-labelledby={typeLabelId} className="grid grid-cols-3 gap-1">
            {WORKFLOW_TYPES.map((item) => (
              <button
                key={item}
                type="button"
                role="radio"
                aria-checked={item === type}
                data-testid={`workflow-type-${item}`}
                title={WORKFLOW_TYPE_HINTS[item]}
                onClick={() => setType(item)}
                className={cn(
                  'flex h-7 min-w-0 items-center justify-center gap-1 rounded-sm border px-1 text-badge',
                  item === type
                    ? 'border-brand bg-brand/15 font-medium text-fg ring-1 ring-brand/40'
                    : 'border-line bg-canvas text-dim hover:border-line-strong hover:text-fg',
                )}
              >
                <WorkflowTypeIcon type={item} className="size-3.5 shrink-0" />
                <span className="truncate">{WORKFLOW_TYPE_LABELS[item]}</span>
              </button>
            ))}
          </div>
          <span className="truncate text-[10px] text-faint">{WORKFLOW_TYPE_HINTS[type]}</span>
        </div>
      )}
      <div className="flex items-center gap-1">
        <input
          autoFocus
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            setTouched(true);
          }}
          spellCheck={false}
          placeholder="例如 斗技"
          className={cn(
            'h-6 min-w-0 flex-1 rounded-sm border bg-canvas px-1.5 text-body text-fg',
            visibleProblem ? 'border-failed' : 'border-line',
          )}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              onCancel();
            }
          }}
        />
        <button
          type="submit"
          disabled={Boolean(problem)}
          className="h-6 shrink-0 rounded-sm bg-brand px-2 text-badge font-medium text-[#0b0d12] hover:opacity-90 disabled:opacity-50"
        >
          {submitLabel}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="h-6 shrink-0 rounded-sm border border-line px-2 text-badge text-dim hover:bg-raised hover:text-fg"
        >
          取消
        </button>
      </div>
      {showDescription && (
        <input
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          spellCheck={false}
          placeholder="备注（可选）"
          className="h-6 rounded-sm border border-line bg-canvas px-1.5 text-badge text-fg"
        />
      )}
      {visibleProblem && <div className="text-badge text-failed">{visibleProblem}</div>}
    </form>
  );
}
