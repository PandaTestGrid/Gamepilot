/**
 * 工作区面板的上半部分 chrome：标题栏（搜索/设置/添加）、搜索框、
 * 添加工作区的手输兜底表单、工作区设置面板。
 *
 * 纯展示 + 调 `useWorkspacePanel` 暴露的动作，状态都在 hook 里。
 */
import { Pencil, Plus, RefreshCw, Search, Settings } from 'lucide-react';
import { type ReactNode } from 'react';

import { CANCEL_BUTTON, ICON, PRIMARY_BUTTON } from '@/features/library/workspace/constants';
import type { WorkspacePanelModel } from '@/features/library/workspace/use-workspace-panel';
import { baseName } from '@/lib/workflow/workspace-tree';
import { cn } from '@/lib/utils';
import { DockPanelHeader } from '@/layout/docking/DockPanelChrome';

export function WorkspaceChrome({ panel }: { readonly panel: WorkspacePanelModel }): ReactNode {
  return (
    <>
      <DockPanelHeader>
        <div className="@container flex h-7 shrink-0 items-center gap-1 overflow-hidden border-b border-line px-2">
        <span className="min-w-0 shrink-0 truncate whitespace-nowrap text-body text-fg">工作区</span>
        <span className="min-w-0 flex-1" />
        <button
          type="button"
          title="搜索工作区与工作流（⌘F）"
          className={ICON}
          onClick={() => panel.setSearchOpen((value) => !value)}
        >
          <Search className="size-3.5" />
        </button>
        <button
          type="button"
          title="工作区设置（路径、重命名、刷新列表）"
          className={cn(ICON, panel.settingsOpen && 'bg-raised text-fg')}
          onClick={() => {
            panel.setSettingsOpen((value) => !value);
            panel.setConfirming('');
          }}
        >
          <Settings className="size-3.5" />
        </button>
        {/* 添加入口做成**看得见的文字按钮**（只放一个 ＋ 图标时用户找不到它）；
            右栏太窄时只留 ＋，否则三枚按钮会把标题挤成两行 */}
        <button
          type="button"
          title="添加工作区（选文件夹 + 起名字）⌘O"
          data-testid="workspace-add"
          onClick={panel.beginAdd}
          disabled={panel.busy}
          className="ml-1 flex h-5 shrink-0 items-center gap-1 rounded-sm border border-line px-1.5 text-badge text-dim hover:bg-raised hover:text-fg disabled:opacity-50 @max-[200px]:px-1"
        >
          <Plus className="size-3" />
          <span className="@max-[200px]:hidden">添加</span>
        </button>
        </div>
      </DockPanelHeader>
      {panel.searchOpen && (
        <div className="border-b border-line px-2 py-1">
          <input
            autoFocus
            value={panel.query}
            onChange={(event) => panel.setQuery(event.target.value)}
            spellCheck={false}
            placeholder="搜索工作区 / 工作流"
            className="h-6 w-full rounded-sm border border-line bg-canvas px-1.5 text-badge text-fg"
          />
        </div>
      )}

      {/* 添加工作区的手输兜底：原生对话框拿不到时在这里输绝对路径，**输了就直接加** */}
      {panel.addStep === 'pick' && (
        <div className="border-b border-line bg-raised px-2 py-1.5">
          <div className="text-badge text-dim">添加工作区 · 选文件夹</div>
          {/* 路径输入框独占一行：右栏最窄能拖到 16%（几百像素），跟按钮挤一行时路径只剩几个字 */}
          <input
            autoFocus
            value={panel.dir}
            onChange={(event) => panel.setDir(event.target.value)}
            spellCheck={false}
            placeholder="/Users/me/Documents/game-a"
            className={cn(
              'mt-1 h-6 w-full rounded-sm border bg-canvas px-1.5 text-badge text-fg',
              panel.dirProblem ? 'border-failed' : 'border-line',
            )}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !panel.dirProblem) {
                event.preventDefault();
                void panel.addDirectory(panel.dir);
              }
            }}
          />
          {panel.dirProblem && panel.dir.trim().length > 0 && (
            <div className="mt-0.5 text-badge text-failed">{panel.dirProblem}</div>
          )}
          {/* 动作单独一行：主按钮撑满 + 取消，取消是**按钮**（以前是行末一个裸文字，还被挤成竖排） */}
          <div className="mt-1 flex items-center gap-1">
            <button
              type="button"
              disabled={panel.busy || Boolean(panel.dirProblem) || panel.dir.trim().length === 0}
              onClick={() => void panel.addDirectory(panel.dir)}
              className={PRIMARY_BUTTON}
            >
              添加这个工作区
            </button>
            <button type="button" onClick={() => panel.setAddStep('closed')} className={CANCEL_BUTTON}>
              取消
            </button>
          </div>
          <div className="mt-0.5 text-badge text-faint">
            没弹出文件夹选择器？直接贴绝对路径，也可以把文件夹拖进列表。
          </div>
        </div>
      )}

      {/* 工作区设置：查看/复制路径、修改工作区显示名、刷新目录列表、切换全部展开/折叠 */}
      {panel.settingsOpen && (
        <div className="space-y-1.5 border-b border-line bg-raised px-2 py-2 text-badge">
          {panel.current ? (
            <>
              <div className="flex items-center justify-between gap-1">
                <span className="font-medium text-fg">
                  当前工作区：{panel.currentName || baseName(panel.current)}
                </span>
                <button
                  type="button"
                  disabled={panel.busy}
                  title="重新扫描磁盘上的工作区与工作流"
                  onClick={panel.refreshAll}
                  className="inline-flex items-center gap-1 rounded-sm border border-line bg-canvas px-1.5 py-0.5 text-[10px] text-dim hover:bg-panel hover:text-fg"
                >
                  <RefreshCw className="size-2.5" />
                  刷新列表
                </button>
              </div>
              <div className="flex items-center gap-1">
                <input
                  readOnly
                  value={panel.current}
                  title={panel.current}
                  className="h-5 min-w-0 flex-1 rounded-sm border border-line bg-canvas px-1.5 font-mono text-[10px] text-faint focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(panel.current);
                  }}
                  className="h-5 shrink-0 rounded-sm border border-line bg-canvas px-1.5 text-[10px] text-dim hover:bg-panel hover:text-fg"
                >
                  复制路径
                </button>
              </div>
              <div className="flex items-center gap-1 pt-0.5">
                <button
                  type="button"
                  onClick={() => {
                    panel.setRenamingWs(panel.renamingWs === panel.current ? '' : panel.current);
                    panel.setSettingsOpen(false);
                  }}
                  className="inline-flex items-center gap-1 rounded-sm border border-line bg-canvas px-1.5 py-0.5 text-[10px] text-dim hover:bg-panel hover:text-fg"
                >
                  <Pencil className="size-2.5" />
                  修改工作区名称
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (panel.collapsed.size > 0) {
                      panel.setCollapsed(new Set());
                    } else {
                      panel.setCollapsed(new Set(panel.rows.map((r) => r.root)));
                    }
                  }}
                  className="inline-flex items-center gap-1 rounded-sm border border-line bg-canvas px-1.5 py-0.5 text-[10px] text-dim hover:bg-panel hover:text-fg"
                >
                  {panel.collapsed.size > 0 ? '全部展开' : '全部收起'}
                </button>
              </div>
            </>
          ) : (
            <div className="text-faint">还没有当前工作区</div>
          )}
        </div>
      )}
    </>
  );
}
