/**
 * 标题栏右侧的面板显隐按钮组（VS Code / Cursor 那种左栏 / 底栏 / 右栏开关）。
 *
 * 原来放在第二行的主工具栏上，现在并到最上面的自绘标题栏里：常用、占位小，
 * 和窗口控件在同一排。
 */
import { Columns2, PanelBottom, PanelLeft, PanelRight } from 'lucide-react';
import { type ReactNode } from 'react';

import { cn } from '@/lib/utils';
import { useUiStore } from '@/stores/ui.store';

export function PaneToggles(): ReactNode {
  const leftPaneOpen = useUiStore((state) => state.leftPaneOpen);
  const editorPaneOpen = useUiStore((state) => state.editorPaneOpen);
  const dockOpen = useUiStore((state) => state.dockOpen);
  const dockTab = useUiStore((state) => state.dockTab);
  const rightPaneOpen = useUiStore((state) => state.rightPaneOpen);
  const toggleLeftPane = useUiStore((state) => state.toggleLeftPane);
  const toggleEditorPane = useUiStore((state) => state.toggleEditorPane);
  const toggleDock = useUiStore((state) => state.toggleDock);
  const toggleRightPane = useUiStore((state) => state.toggleRightPane);

  return (
    <div className="flex shrink-0 items-center gap-0.5">
      <button
        type="button"
        onClick={toggleLeftPane}
        title={leftPaneOpen ? '收起左侧栏（画面）' : '展开左侧栏（画面）'}
        aria-label={leftPaneOpen ? '收起左侧栏' : '展开左侧栏'}
        className={cn(
          'flex size-6 items-center justify-center rounded-sm transition-colors',
          leftPaneOpen ? 'bg-active text-fg' : 'text-dim hover:bg-raised hover:text-fg',
        )}
      >
        <PanelLeft className="size-4" />
      </button>
      <button
        type="button"
        onClick={toggleEditorPane}
        title={editorPaneOpen ? '收起中间栏（工作流）' : '展开中间栏（工作流）'}
        aria-label={editorPaneOpen ? '收起中间栏' : '展开中间栏'}
        className={cn(
          'flex size-6 items-center justify-center rounded-sm transition-colors',
          editorPaneOpen ? 'bg-active text-fg' : 'text-dim hover:bg-raised hover:text-fg',
        )}
      >
        <Columns2 className="size-4" />
      </button>
      <button
        type="button"
        onClick={() => toggleDock('console')}
        title={dockOpen && dockTab === 'console' ? '收起控制台' : '展开控制台'}
        aria-label={dockOpen && dockTab === 'console' ? '收起控制台抽屉' : '展开控制台抽屉'}
        className={cn(
          'flex size-6 items-center justify-center rounded-sm transition-colors',
          dockOpen && dockTab === 'console' ? 'bg-active text-fg' : 'text-dim hover:bg-raised hover:text-fg',
        )}
      >
        <PanelBottom className="size-4" />
      </button>
      <button
        type="button"
        onClick={toggleRightPane}
        title={rightPaneOpen ? '收起右侧栏（工作区）' : '展开右侧栏（工作区）'}
        aria-label={rightPaneOpen ? '收起右侧栏' : '展开右侧栏'}
        className={cn(
          'flex size-6 items-center justify-center rounded-sm transition-colors',
          rightPaneOpen ? 'bg-active text-fg' : 'text-dim hover:bg-raised hover:text-fg',
        )}
      >
        <PanelRight className="size-4" />
      </button>
    </div>
  );
}
