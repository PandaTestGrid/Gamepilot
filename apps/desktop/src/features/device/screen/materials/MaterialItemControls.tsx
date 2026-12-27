import { Loader2, Pencil, Power, Trash2 } from 'lucide-react';
import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';
import type { RecognizerView } from '@/types';
import type { MaterialItemState } from './material-item-state';
import type { MaterialItemActions } from './use-material-item-actions';

export interface MaterialItemProps {
  readonly item: RecognizerView;
  readonly deviceId: string;
  readonly galleryRevision: string;
  readonly state: MaterialItemState;
  readonly actions: MaterialItemActions;
}

export function MaterialName({ label, actions, compact = false }: {
  readonly label: string;
  readonly actions: MaterialItemActions;
  readonly compact?: boolean;
}): ReactNode {
  const { editing } = actions;
  return editing ? (
    <input
      autoFocus
      data-testid="recognizer-name-input"
      value={editing.value}
      aria-label={`${label} 改名`}
      aria-invalid={Boolean(editing.error)}
      title={editing.error ?? '回车保存 · Esc 取消'}
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => actions.changeName(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') actions.submitName();
        else if (event.key === 'Escape') actions.cancelName();
      }}
      onBlur={actions.blurName}
      className={cn(
        'rounded-sm border bg-canvas px-1 text-fg outline-none',
        compact ? 'h-5 w-full text-[11px]' : 'h-[20px] w-28 shrink-0 text-body',
        editing.error ? 'border-failed' : 'border-brand',
      )}
    />
  ) : (
    <button
      type="button"
      data-testid="recognizer-name"
      title="双击改名（引用它的节点/边会一起改）"
      onDoubleClick={actions.beginRename}
      className={cn('truncate text-left hover:text-brand', compact ? 'w-full text-[11px] text-fg' : 'w-28 shrink-0 text-body')}
    >
      {label}
    </button>
  );
}

export function MaterialItemActionsBar({ item, state, actions, compact = false }: {
  readonly item: RecognizerView;
  readonly state: MaterialItemState;
  readonly actions: MaterialItemActions;
  readonly compact?: boolean;
}): ReactNode {
  const { enabled, togglePending, blocked, usageText } = state;
  const actionClass = cn('inline-flex size-5 items-center justify-center rounded-sm', !compact && 'shrink-0');
  const iconSize = compact ? 'size-3' : 'size-3.5';
  const deleteTitle = compact
    ? (blocked ? `删不掉：${usageText}` : `删除 ${item.label}`)
    : (blocked
        ? `删不掉：${usageText}。先到工作流里把这些引用去掉（节点的进入条件 / 边的判断条件 / 动作目标）`
        : `删除 ${item.label}（模板文件一起删）`);
  return (
    <>
      {item.type === 'yolo' ? (
        <button
          type="button"
          data-testid="recognizer-edit"
          aria-label={`编辑 ${item.label}`}
          aria-pressed={actions.editActive}
          title="在中间编辑器编辑示例 / 阈值 / 分辨率 / 分块"
          onClick={actions.edit}
          className={cn(actionClass, 'text-brand hover:bg-raised')}
        >
          <Pencil className="size-3" strokeWidth={2} />
        </button>
      ) : null}
      <button
        type="button"
        data-testid="recognizer-power"
        role="switch"
        aria-checked={enabled}
        aria-busy={togglePending}
        aria-label={`${item.label} 参与识别`}
        title={enabled ? '关闭识别：不再命中，保留素材和引用' : '开启识别：恢复参与命中判断'}
        disabled={togglePending}
        onClick={actions.toggle}
        className={cn(
          'inline-flex items-center justify-center rounded-sm hover:bg-raised disabled:opacity-40',
          compact ? 'size-5' : 'size-6 shrink-0',
          enabled ? 'text-brand hover:text-fg' : 'text-faint hover:text-brand',
        )}
      >
        {togglePending ? <Loader2 className={cn(iconSize, 'animate-spin')} /> : <Power className={iconSize} strokeWidth={1.75} />}
      </button>
      <button
        type="button"
        data-testid="recognizer-remove"
        disabled={blocked}
        aria-label={`删除 ${item.label}`}
        title={deleteTitle}
        onClick={actions.remove}
        className={cn(actionClass, blocked ? 'cursor-not-allowed text-faint opacity-50' : 'text-failed hover:bg-raised')}
      >
        <Trash2 className="size-3" strokeWidth={2} />
      </button>
    </>
  );
}
