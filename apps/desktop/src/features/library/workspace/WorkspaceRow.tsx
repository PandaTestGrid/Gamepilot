/**
 * 工作区行（= 一个文件夹）：箭头展开/收起，点名字切工作区；行尾悬停出
 * ＋（新建工作流）、改名、从列表移除、删除目录。
 *
 * 下面还能挂：重命名表单、行内二次确认、起名表单、以及当前工作区的 `WorkflowRow` 列表。
 */
import { ChevronDown, ChevronRight, Folder, FolderMinus, Pencil, Plus, Trash2 } from 'lucide-react';
import { type ReactNode } from 'react';

import { LIST_ROW, CONFIRM_BUTTON } from '@/features/library/workspace/constants';
import { WorkflowRow } from '@/features/library/workspace/WorkflowRow';
import type { WorkspacePanelModel } from '@/features/library/workspace/use-workspace-panel';
import { WorkflowNameForm } from '@/layout/run/WorkflowNameForm';
import type { WorkspaceSummary } from '@/lib/rpc';
import { cn } from '@/lib/utils';

export function WorkspaceRow({
  workspace,
  panel,
}: {
  readonly workspace: WorkspaceSummary;
  readonly panel: WorkspacePanelModel;
}): ReactNode {
  const active = workspace.active || workspace.root === panel.current;
  const unlinking = panel.confirming === `unlist:${workspace.root}`;
  const deletingWs = panel.confirming === `delete:${workspace.root}`;
  /**
   * 展开/收起**每个工作区各自独立**：展开「调试」不会把「阴阳师」收起来。
   * 箭头只管自己的状态；点名字才是切换当前工作区。
   */
  const folded = panel.collapsed.has(workspace.root);
  const workflowCount = panel.workflowsFor(workspace.root).length;

  return (
    <div>
      {/* 工作区行（= 一个文件夹）：箭头管展开/收起，**点名字 = 切到这个工作区**
            （已经在这个工作区里 → 点名字就是展开/收起，和 IDE 一样）；
            行尾悬停出：＋（新建工作流）、改名、从列表移除、删除工作区目录。 */}
      <div
        data-testid="workspace-row"
        data-active={active ? 'true' : 'false'}
        className={cn(LIST_ROW, 'group text-fg hover:bg-raised')}
      >
        <button
          type="button"
          aria-expanded={!folded}
          data-testid="workspace-disclosure"
          title={folded ? '展开' : '收起'}
          onClick={() => panel.toggle(workspace.root)}
          className="shrink-0 text-faint hover:text-fg"
        >
          {folded ? <ChevronRight className="size-3" /> : <ChevronDown className="size-3" />}
        </button>
        <Folder className="size-3.5 shrink-0 text-faint" />
        <button
          type="button"
          title={`${workspace.root}\n点一下切到这个工作区`}
          data-testid="workspace-switch"
          onClick={() => panel.openWorkspace(workspace.root, workspace.name, active)}
          className="min-w-0 flex-1 truncate text-left"
        >
          {workspace.name}
        </button>
        {folded && workflowCount > 0 && (
          <span className="shrink-0 text-faint group-hover:hidden">{workflowCount} 个工作流</span>
        )}
        {!workspace.exists && <span className="shrink-0 text-failed">目录不存在</span>}
        <span
          className={cn(
            'flex shrink-0 items-center gap-0.5',
            'opacity-0 group-hover:opacity-100 focus-within:opacity-100',
          )}
        >
          {workspace.exists && (
            <>
              <button
                type="button"
                disabled={panel.busy}
                title={`在「${workspace.name}」里新建工作流`}
                data-testid="workspace-new-session"
                onClick={() => void panel.beginSession(workspace.root, workspace.name, active)}
                className="rounded-sm p-0.5 text-dim hover:bg-raised hover:text-fg disabled:opacity-50"
              >
                <Plus className="size-3" />
              </button>
              <button
                type="button"
                disabled={panel.busy}
                title={`重命名工作区「${workspace.name}」`}
                onClick={() => {
                  panel.setConfirming('');
                  panel.setRenamingWs(panel.renamingWs === workspace.root ? '' : workspace.root);
                }}
                className="rounded-sm p-0.5 text-faint hover:bg-raised hover:text-fg disabled:opacity-50"
              >
                <Pencil className="size-3" />
              </button>
            </>
          )}
          <button
            type="button"
            disabled={panel.busy}
            title="只从列表移除（保留磁盘上的文件夹与工作流）"
            data-testid="workspace-row-unlist"
            onClick={() => {
              panel.setRenamingWs('');
              panel.setConfirming(unlinking ? '' : `unlist:${workspace.root}`);
            }}
            className="rounded-sm p-0.5 text-faint hover:bg-raised hover:text-fg disabled:opacity-50"
          >
            <FolderMinus className="size-3" />
          </button>
          {workspace.exists && (
            <button
              type="button"
              disabled={panel.busy}
              title="删除工作区（连同磁盘目录一起删除，不可恢复）"
              data-testid="workspace-row-delete"
              onClick={() => {
                panel.setRenamingWs('');
                panel.setConfirming(deletingWs ? '' : `delete:${workspace.root}`);
              }}
              className="rounded-sm p-0.5 text-faint hover:bg-raised hover:text-failed disabled:opacity-50"
            >
              <Trash2 className="size-3" />
            </button>
          )}
        </span>
      </div>

      {/* 工作区重命名表单 */}
      {panel.renamingWs === workspace.root && (
        <WorkflowNameForm
          title={`修改工作区「${workspace.name}」显示名称`}
          initial={workspace.name}
          submitLabel="保存"
          onSubmit={(nextName) => {
            panel.setRenamingWs('');
            panel.renameWorkspace(workspace.root, nextName);
          }}
          onCancel={() => panel.setRenamingWs('')}
        />
      )}

      {/* 工作区行内二次确认：从列表移除 / 彻底删除工作区目录 */}
      {unlinking && (
        <div className="border-b border-line bg-raised px-2 py-1.5 text-badge">
          <div className="text-dim">只把工作区「{workspace.name}」从列表移除？</div>
          <div className="mt-0.5 text-faint">磁盘上的文件一个都不会动，随时可以再添加回来。</div>
          <div className="mt-1 flex items-center gap-1">
            <button
              type="button"
              disabled={panel.busy}
              onClick={() => void panel.remove(workspace.root, false)}
              className={CONFIRM_BUTTON}
            >
              确认移除
            </button>
            <button type="button" className={CONFIRM_BUTTON} onClick={() => panel.setConfirming('')}>
              取消
            </button>
          </div>
        </div>
      )}

      {deletingWs && (
        <div className="border-b border-line bg-raised px-2 py-1.5 text-badge">
          <div className="text-dim">把工作区「{workspace.name}」整个删除？</div>
          <div className="mt-0.5 text-faint">目录和里面的工作流都会被删掉。</div>
          <div className="mt-0.5 font-medium text-failed">删除后不可恢复。</div>
          <div className="mt-1 flex items-center gap-1">
            <button
              type="button"
              disabled={panel.busy}
              onClick={() => void panel.remove(workspace.root, true)}
              className="shrink-0 rounded-sm border border-failed px-1.5 py-0.5 text-failed hover:bg-raised"
            >
              确认删除
            </button>
            <button type="button" className={CONFIRM_BUTTON} onClick={() => panel.setConfirming('')}>
              取消
            </button>
          </div>
        </div>
      )}

      {/* ＋ 之后的起名表单：挂在**那个工作区行下面**，提交才建（新建时可以选类型） */}
      {panel.sessionIn === workspace.root && (
        <WorkflowNameForm
          title={`在「${workspace.name}」里新建工作流`}
          submitLabel="创建"
          showDescription
          showType
          onSubmit={panel.submitSession}
          onCancel={() => panel.setSessionIn('')}
        />
      )}

      {/* 当前工作区下面挂它的工作流（相对时间来自 workspace.tree 的 modified）：
            圆点 + 名字 + 右对齐时间；当前那条圆点是**蓝色实心**、整行深灰底（文字不整体变蓝）；
            悬停出「改 / 复 / 删」三个小图标（点名字 = 切过去）。
            折叠时整段不渲染（`aria-expanded=false` 在那个箭头上）。 */}
      {!folded &&
        panel
          .workflowsFor(workspace.root)
          .map((workflow) => (
            <WorkflowRow
              key={workflow.root}
              workflow={workflow}
              busy={panel.busy}
              panel={panel}
              parentRoot={workspace.root}
            />
          ))}

      {/* 目录被用户在 Finder 里删了：提供显式文字入口"从列表移除" */}
      {!workspace.exists && !unlinking && (
        <button
          type="button"
          className="px-2 py-0.5 pl-7 text-badge text-dim hover:text-fg"
          onClick={() => panel.setConfirming(`unlist:${workspace.root}`)}
        >
          从列表移除
        </button>
      )}
    </div>
  );
}
