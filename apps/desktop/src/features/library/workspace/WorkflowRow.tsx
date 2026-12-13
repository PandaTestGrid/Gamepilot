/**
 * 工作流行：`• 名字 ……… 时间` + 悬停的「导 / 入 / 改 / 复 / 删」。
 *
 * 这些操作以前在另一个「树」组件里（和这个区域并排重复渲染同一份列表，已删掉），
 * 现在挂在**这一行**上：点名字切过去、导出/导入工作流压缩包（.zip，含模板）、
 * 铅笔改名（内联表单）、复制、删除（行内二次确认）。
 */
import { Copy, FileDown, FileUp, Pencil, Trash2 } from 'lucide-react';
import { type ReactNode, useState } from 'react';

import { WorkflowScheduleMark } from './WorkflowScheduleMark';
import { WorkflowNameForm } from '@/layout/run/WorkflowNameForm';
import { RunLiveDot } from '@/layout/shell/RunBusySpinner';
import { RunTargetList, RunTargetsTrigger } from '@/layout/shell/RunTargetsMenu';
import { WorkflowTypeIcon } from '@/layout/shell/WorkflowTypeIcon';
import { type WorkflowSummary } from '@/lib/rpc';
import { useLiveWorkflow, useRunningDevicesForWorkflow } from '@/lib/hooks/useLiveWorkflow';
import { cn } from '@/lib/utils';
import { exportWorkflowArchive } from '@/features/library/workspace/export-workflow';
import { importWorkflowArchive } from '@/features/library/workspace/import-workflow';
import { WORKFLOW_TYPE_LABELS, workflowTypeOf } from '@/lib/workflow/workflow-type';
import { relativeTime } from '@/lib/workflow/workspace-tree';
import { useLibraryStore } from '@/stores/library.store';
import { useSessionStore } from '@/stores/session.store';
import { CONFIRM_BUTTON, ROW_ICON, WORKFLOW_ROW } from '@/features/library/workspace/constants';
import type { WorkspacePanelModel } from '@/features/library/workspace/use-workspace-panel';

export function WorkflowRow({
  workflow,
  busy,
  panel,
  parentRoot,
}: {
  readonly workflow: WorkflowSummary;
  readonly busy: boolean;
  readonly panel: WorkspacePanelModel;
  /** 这个工作流属于哪个工作区（不在当前工作区时要先切过去）。 */
  readonly parentRoot: string;
}): ReactNode {
  const currentWorkflowRoot = useSessionStore((state) => state.currentWorkflow?.root ?? '');
  const renameWorkflow = useLibraryStore((state) => state.renameWorkflow);
  const duplicateWorkflow = useLibraryStore((state) => state.duplicateWorkflow);
  const removeWorkflow = useLibraryStore((state) => state.removeWorkflow);

  /** '' | 'rename' | 'delete' —— 行内表单/确认，不用浏览器 prompt */
  const [form, setForm] = useState('');
  const [runOpen, setRunOpen] = useState(false);
  const isCurrent = workflow.root === currentWorkflowRoot;
  const live = useLiveWorkflow(workflow.root);
  const runners = useRunningDevicesForWorkflow(workflow.root);
  /** 行上的类型小标签（老引擎没有 type → 流程） */
  const type = workflowTypeOf(workflow.type);
  const typeLabel = WORKFLOW_TYPE_LABELS[type];

  // 没有设备在跑时菜单直接收起：用派生值而不是 effect 里 setState（会触发级联渲染）
  const runMenuOpen = runOpen && runners.length > 0;
  const run = (task: Promise<boolean>): void => {
    setForm('');
    void task;
  };
  /** 先确保这个工作流所在的工作区是当前工作区（RPC 以当前工作区为准），再发动作。 */
  const withWorkspace = async (task: () => Promise<boolean>): Promise<boolean> => {
    if (!(await panel.ensureCurrentWorkspace(parentRoot))) {
      return false;
    }
    return task();
  };

  /** 导出/导入走的是**目录**（引擎按 dir 打包/解包），不依赖"当前工作流"，也不切来切去。 */
  const exportArchive = async (): Promise<void> => {
    await exportWorkflowArchive(workflow.name, workflow.root);
  };

  const importArchive = async (): Promise<void> => {
    // 解压出来要落在**这个工作流所在的工作区**里，所以先把那个工作区切过来
    if (!(await panel.ensureCurrentWorkspace(parentRoot))) {
      return;
    }
    await importWorkflowArchive();
  };

  return (
    <div data-testid="workspace-workflow-row" aria-current={isCurrent ? 'true' : undefined}>
      <div className={cn(WORKFLOW_ROW, 'group', isCurrent ? 'bg-active text-dim' : 'text-dim')}>
        {live ? (
          <RunLiveDot />
        ) : (
          /* 文件类型 logo 放在**名字前面**（像代码编辑器的文件图标）；当前那份用品牌色 */
          <span
            data-testid="workflow-type"
            data-type={type}
            data-current={isCurrent ? 'true' : 'false'}
            title={typeLabel}
            className={cn(
              'flex size-3.5 shrink-0 items-center justify-center',
              isCurrent ? 'text-brand' : 'text-faint',
            )}
          >
            <WorkflowTypeIcon type={type} className="size-3.5" />
          </span>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            if (live && runners.length > 0) {
              setRunOpen((open) => !open);
              return;
            }
            void panel.openWorkflow(parentRoot, workflow.root);
          }}
          title={
            workflow.error
              ? `${workflow.root}\n${workflow.error}`
              : live
                ? runners.length
                  ? `${workflow.root}\n运行中 · ${runners.map((runner) => runner.name).join('、')}`
                  : `${workflow.root}\n运行中`
                : workflow.root
          }
          className={cn('min-w-0 flex-1 truncate text-left', live ? 'text-brand' : undefined)}
        >
          {workflow.name}
        </button>
        <WorkflowScheduleMark workflow={workflow} />
        {workflow.error ? (
          /* 读不回来的工作流要**看得见**：计数是 0，别让人以为它是空图 */
          <span
            data-testid="workflow-error"
            title={workflow.error}
            className="shrink-0 text-failed group-hover:hidden"
          >
            ⚠ 读不了
          </span>
        ) : live && runners.length > 0 ? (
          <RunTargetsTrigger
            runners={runners}
            open={runMenuOpen}
            onToggle={() => setRunOpen((open) => !open)}
          />
        ) : live ? (
          <span className="shrink-0 text-brand">运行中</span>
        ) : (
          <span className="shrink-0 text-faint group-hover:hidden">{relativeTime(workflow.modified)}</span>
        )}
        {live ? null : (
          <span className="hidden shrink-0 items-center gap-1 group-hover:flex">
            <button
              type="button"
              title="导出工作流压缩包（含模板）"
              className={ROW_ICON}
              disabled={busy}
              onClick={() => void exportArchive()}
            >
              <FileDown className="size-3" />
            </button>
            <button
              type="button"
              title="导入工作流压缩包（.zip）"
              className={ROW_ICON}
              disabled={busy}
              onClick={() => void importArchive()}
            >
              <FileUp className="size-3" />
            </button>
            <button
              type="button"
              title="重命名"
              className={ROW_ICON}
              onClick={() => setForm(form === 'rename' ? '' : 'rename')}
            >
              <Pencil className="size-3" />
            </button>
            <button
              type="button"
              title="复制一份"
              className={ROW_ICON}
              disabled={busy}
              onClick={() =>
                run(withWorkspace(() => duplicateWorkflow(workflow.root, `${workflow.name}-副本`)))
              }
            >
              <Copy className="size-3" />
            </button>
            <button
              type="button"
              title="删除（真删除，不可恢复）"
              className={cn(ROW_ICON, 'hover:text-failed')}
              onClick={() => setForm(form === 'delete' ? '' : 'delete')}
            >
              <Trash2 className="size-3" />
            </button>
          </span>
        )}
      </div>
      {runMenuOpen && live ? (
        <div className="border-b border-line bg-raised/60 pl-5" data-testid="workflow-run-targets">
          <RunTargetList workflowRoot={workflow.root} runners={runners} />
        </div>
      ) : null}

      {form === 'rename' && (
        <WorkflowNameForm
          title={`重命名「${workflow.name}」`}
          initial={workflow.name}
          submitLabel="重命名"
          onSubmit={(next) => run(withWorkspace(() => renameWorkflow(workflow.root, next)))}
          onCancel={() => setForm('')}
        />
      )}

      {form === 'delete' && (
        <div className="flex items-center gap-1 border-b border-line bg-raised px-2 py-1 text-badge">
          <span className="min-w-0 flex-1 truncate text-dim">
            删除「{workflow.name}」？连同目录里的模板一起删掉，
            <span className="text-failed">删除后不可恢复</span>。
          </span>
          <button
            type="button"
            disabled={busy}
            className="shrink-0 rounded-sm border border-failed px-1.5 py-0.5 text-failed hover:bg-raised"
            onClick={() => run(withWorkspace(() => removeWorkflow(workflow.root)))}
          >
            确认删除
          </button>
          <button type="button" className={CONFIRM_BUTTON} onClick={() => setForm('')}>
            取消
          </button>
        </div>
      )}
    </div>
  );
}
