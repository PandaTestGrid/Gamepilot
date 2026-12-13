/** 工作区列表（文件夹 › 工作流）。添加工作区用 native-dialog 或手输路径；⌘O/⌘F/Esc 见契约 v4 §3.2。 */
import { Plus } from 'lucide-react';
import { type ReactNode, useRef } from 'react';

import { WorkspaceChrome } from '@/features/library/workspace/WorkspaceChrome';
import { WorkspaceRow } from '@/features/library/workspace/WorkspaceRow';
import { useWorkspacePanel } from '@/features/library/workspace/use-workspace-panel';
import { cn } from '@/lib/utils';

export function WorkspacePanel(): ReactNode {
  const dropTarget = useRef<HTMLDivElement>(null);
  const panel = useWorkspacePanel(dropTarget);

  return (
    <div
      ref={dropTarget}
      className={cn(
        'relative flex h-full min-h-0 w-full flex-col',
        panel.dropping && 'ring-1 ring-brand ring-inset',
      )}
      data-testid="workspace-region"
    >
      {panel.dropping && (
        <div
          data-testid="workspace-drop-hint"
          className="pointer-events-none absolute inset-x-0 top-0 z-10 bg-brand px-2 py-0.5 text-center text-badge font-medium text-[#0b0d12]"
        >
          松手就把它添加为工作区
        </div>
      )}
      <WorkspaceChrome panel={panel} />

      <div className="min-h-0 flex-1 overflow-auto py-1" data-testid="workspace-list">
        {panel.rows.map((workspace) => (
          <WorkspaceRow key={workspace.root} workspace={workspace} panel={panel} />
        ))}

        {panel.rows.length === 0 && (
          <div className="px-2 py-2 text-badge text-faint">
            {panel.workspaces.length === 0 ? '还没有工作区' : '没有匹配的工作区'}
          </div>
        )}

        {/* 有工作区但一个工作流都没有 → 给一条明确出路：输名字建第一个工作流（契约 §3.3） */}
        {panel.emptyRegion && (
          <div className="px-2 pb-1">
            <div className="py-1 text-badge text-faint">这个工作区还没有工作流</div>
            <button
              type="button"
              disabled={panel.busy}
              onClick={() => panel.setSessionIn(panel.current)}
              className="flex w-full items-center gap-1.5 rounded-sm border border-line px-2 py-1 text-badge text-dim hover:bg-raised hover:text-fg disabled:opacity-50"
            >
              <Plus className="size-3" />
              新建工作流
            </button>
          </div>
        )}

        {/* 一个工作区都没有：主按钮添加（**手输表单已经开着时不再重复摆一个蓝色按钮**） */}
        {panel.workspaces.length === 0 && panel.addStep === 'closed' && (
          <div className="px-2 pb-1">
            <button
              type="button"
              disabled={panel.busy}
              onClick={panel.beginAdd}
              className="flex w-full items-center gap-1.5 rounded-sm bg-brand px-2 py-1 text-badge font-medium text-[#0b0d12] hover:opacity-90 disabled:opacity-50"
            >
              <Plus className="size-3" />
              添加工作区…
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
