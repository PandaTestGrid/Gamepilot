/**
 * 工作流画布：流程工作流的内容文件 `graph.json` → `flow.steps`（Automa 式步骤链）。
 * 识别器在清单 `workflow.json` 的 recognizers；不再编辑 nodes/edges 状态图。
 */
import { Component, Fragment, type ReactNode, useEffect, useRef } from 'react';
import { Minimize2 } from 'lucide-react';

import { FlowGlobalSettingsDrawer } from '@/features/graph/flow/FlowGlobalSettingsDrawer';
import { WorkflowWorkspace } from '@/features/graph/flow/WorkflowWorkspace';
import { GraphStartPage } from '@/features/graph/GraphStartPage';
import { GraphTabs } from '@/features/graph/GraphTabs';
import { GraphToolbar } from '@/features/graph/GraphToolbar';
// Jev/Policy are editor tabs here; keep the existing panel implementations shared with the bottom drawer.
import { JevPanel } from '@/features/jev/JevPanel';
import { PolicyPanel } from '@/features/policy/PolicyPanel';
import { FlowRunLogPanel } from '@/layout/run/FlowRunLogPanel';
import { PanelShell } from '@/layout/shell/PanelShell';
import { PanelTabList } from '@/layout/shell/PanelTabBar';
import { WorkflowTypeIcon } from '@/layout/shell/WorkflowTypeIcon';
import { WorkflowRunControl } from '@/layout/run/WorkflowRunControl';
import { WorkflowToolbarActions } from '@/layout/run/WorkflowToolbarActions';
import { devLog } from '@/lib/rpc';
import { taskName } from '@/lib/workflow/task-name';
import { workflowTypeOf } from '@/lib/workflow/workflow-type';
import { cachedWorkflowType, rememberWorkflowType } from '@/lib/workflow/workflow-type-cache';
import { useLibraryStore } from '@/stores/library.store';
import { workflowRootKey } from '@/stores/ui.store';
import { useGraphStore } from '@/stores/graph.store';
import { useSessionStore } from '@/stores/session.store';
import { useUiStore } from '@/stores/ui.store';
import { useWorkspaceModeStore } from '@/stores/workspace-mode.store';
import { useExtensionWorkbench } from '@/features/extensions/extension-workbench.store';
import { useMapDocumentsStore } from '@/stores/map-documents.store';
import { useTargetFollowProjectStore } from '@/stores/target-follow-project.store';
import { useTrainingProjectSelectionStore } from '@/layout/training/training-project-selection.store';

class CanvasBoundary extends Component<
  { children: ReactNode; resetKey: string },
  { failed: boolean; message: string; generation: number }
> {
  override state = { failed: false, message: '', generation: 0 };

  static getDerivedStateFromError(error: unknown): { failed: boolean; message: string } {
    return { failed: true, message: error instanceof Error ? error.message : String(error) };
  }

  override componentDidCatch(error: unknown, info: { componentStack?: string | null }): void {
    const stack = error instanceof Error ? (error.stack ?? '').split('\n').slice(0, 4).join(' | ') : '';
    const where = (info.componentStack ?? '').trim().split('\n').slice(0, 3).join(' < ');
    devLog(`画布出错（已隔离，可重建）: ${String(error)} ${stack} @ ${where}`);
  }

  override componentDidUpdate(previous: { resetKey: string }): void {
    // 换了工作流：旧图造成的错误不该留着
    if (this.state.failed && previous.resetKey !== this.props.resetKey) {
      this.setState((state) => ({ failed: false, message: '', generation: state.generation + 1 }));
    }
  }

  override render(): ReactNode {
    if (this.state.failed) {
      return (
        <div className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center text-badge text-faint">
          <span>画布渲染出错了（已隔离，其它面板不受影响）</span>
          {this.state.message ? (
            <span className="max-w-full truncate text-[10px]" title={this.state.message}>
              {this.state.message}
            </span>
          ) : null}
          <button
            type="button"
            onClick={() => {
              this.setState((state) => ({ failed: false, message: '', generation: state.generation + 1 }));
            }}
            className="rounded-sm border border-line px-2 py-0.5 text-dim hover:bg-raised hover:text-fg"
          >
            重建画布
          </button>
        </div>
      );
    }
    return <Fragment key={this.state.generation}>{this.props.children}</Fragment>;
  }
}
export function GraphPane({
  detachedRunLog = false,
  documentWindow = false,
  onRedock,
}: {
  readonly detachedRunLog?: boolean;
  /** 独立工作流窗口：不显示主窗口那排文档标签，改用单标签 + 收回按钮 */
  readonly documentWindow?: boolean;
  readonly onRedock?: () => void;
} = {}): ReactNode {
  // Both subscriptions must run on every render; `||` between hooks would skip the second one.
  const mapOpened = useMapDocumentsStore((state) => state.documents.length > 0);
  const targetFollowOpened = useTargetFollowProjectStore((state) => state.documents.length > 0);
  const navigationOpened = mapOpened || targetFollowOpened;
  const trainingOpened = useTrainingProjectSelectionStore((state) => state.documents.length > 0);
  const mode = useWorkspaceModeStore((state) => state.mode);
  const extensionTabs = useExtensionWorkbench((state) => state.panels.filter((item) => item.location !== 'window').length);
  const openWorkflowTabs = useUiStore((state) => state.openWorkflowTabs);
  const openWorkflowTab = useUiStore((state) => state.openWorkflowTab);
  const workflowItems = useLibraryStore((state) => state.workflows);
  const currentWorkflow = useSessionStore((state) => state.currentWorkflow);
  const workflowRoot = currentWorkflow?.root ?? '';
  const refreshGraph = useGraphStore((state) => state.refresh);
  const libraryWorkflow = workflowItems.find(
    (item) => workflowRootKey(item.root) === workflowRootKey(workflowRoot),
  );
  const hasKnownWorkflow =
    Boolean(workflowRoot) &&
    Boolean(
      libraryWorkflow ||
        // 切工作区/工作流后列表可能还没刷新：引擎已经切好了当前工作流，就别当成"不存在"
        // （否则会闪一下开始页，甚至按错误的兜底类型打开编辑器）。
        (currentWorkflow?.root &&
          workflowRootKey(currentWorkflow.root) === workflowRootKey(workflowRoot)),
    );
  /**
   * 当前工作流的类型：**决定主编辑区直接打开哪个编辑器**。
   * 类型绑在文件上（清单 `workflow.json` 的 `type`）。
   * 优先级：引擎 `project.get` 的 `type` → 工作区列表里的 type → 上次记住的类型；
   * 三者都没有（老引擎 + 从没打开过）才按流程兜底。这样切工作区时列表没刷新、
   * 或引擎稍慢一拍，Jev / 行为树都不会先按流程打开。
   */
  const declaredType = currentWorkflow?.type || libraryWorkflow?.type;
  const currentWorkflowType = workflowRoot
    ? declaredType
      ? workflowTypeOf(declaredType)
      : (cachedWorkflowType(workflowRoot) ?? 'flow')
    : 'flow';
  useEffect(() => {
    // 只缓存明确声明过的类型；"未知按流程兜底"不写进缓存，避免把错误类型记住。
    if (workflowRoot && declaredType) {
      rememberWorkflowType(workflowRoot, workflowTypeOf(declaredType));
    }
  }, [workflowRoot, declaredType]);

  useEffect(() => {
    if (!workflowRoot) {
      return;
    }
    void refreshGraph();
  }, [workflowRoot, refreshGraph]);

  const startPageOpen = useUiStore((state) => state.startPageOpen);
  const lastAutoOpenedRoot = useRef('');
  useEffect(() => {
    // 开始页开着时不要替用户开图（否则恢复出来的那张会立刻把开始页顶掉）
    if (!workflowRoot || !hasKnownWorkflow || startPageOpen) {
      lastAutoOpenedRoot.current = '';
      return;
    }
    if (lastAutoOpenedRoot.current !== workflowRoot) {
      openWorkflowTab(workflowRoot);
      lastAutoOpenedRoot.current = workflowRoot;
    }
  }, [workflowRoot, hasKnownWorkflow, openWorkflowTab, startPageOpen]);

  /** 开始页点一条 → 开始页收起（真实入口在 `GraphStartPage` 的 `onOpen`）。 */
  const openFromStartPage = (root: string): void => {
    if (!root) {
      return;
    }
    useUiStore.getState().hideStartPage();
    void useSessionStore.getState().switchWorkflow(root);
  };

  /**
   * 当前工作流是否**以标签打开着**：没打开就没有文档可看，显示开始页，
   * 而不是按类型钻进策略 / Jev 编辑器（开始页开着时也一样）。
   */
  const currentTabOpen =
    Boolean(workflowRoot) &&
    openWorkflowTabs.some((root) => workflowRootKey(root) === workflowRootKey(workflowRoot));
  const showStartPage = startPageOpen || !currentTabOpen;
  const showDocument = Boolean(workflowRoot) && !showStartPage;
  const showEditorTabs = Boolean(workflowRoot) && !startPageOpen;
  /**
   * 顶部工具条 = **当前文档的执行/编辑动作区，所有类型同一套样式**：
   * - 流程：运行 / 分屏 / 自动排版 / 撤销 / 全局配置（`GraphToolbar`）；
   * - 行为树 / Jev：同一条工具条里的 ▶ / ■ 运行按钮 + 该文档的动作按钮
   *   （比如行为树的「自动排列」），由面板把执行适配器与动作注册上来；
   *   面板里不再有「策略树 | 自动排列 | 运行策略」这种独立动作行。
   */
  const kind = currentWorkflowType === 'policy' ? 'policy' : 'jev';
  const documentTabs = documentWindow ? (
    <PanelTabList>
      <div
        role="tab"
        aria-selected="true"
        className="flex min-w-0 flex-1 items-center gap-1 bg-canvas px-2.5 text-badge leading-7 text-fg"
      >
        <WorkflowTypeIcon type={currentWorkflowType} />
        <span className="min-w-0 truncate">{taskName(workflowRoot)}</span>
      </div>
      <button
        type="button"
        title="把标签收回主窗口"
        aria-label="收回主窗口"
        onClick={() => onRedock?.()}
        className="flex shrink-0 items-center gap-1 border-l border-line px-2 text-badge text-dim hover:bg-raised hover:text-fg"
      >
        <Minimize2 className="size-3" />
        收回
      </button>
    </PanelTabList>
  ) : null;
  const actions = !showDocument ? undefined : currentWorkflowType === 'flow' ? (
    <GraphToolbar />
  ) : (
    <>
      <WorkflowRunControl kind={kind} />
      <WorkflowToolbarActions kind={kind} />
    </>
  );
  return (
    <PanelShell
      title="工作流"
      tabs={
        documentTabs ??
        (showEditorTabs || trainingOpened || navigationOpened || extensionTabs > 0 ? (
          <GraphTabs extraDocuments={extensionTabs} />
        ) : undefined)
      }
      actions={mode ? undefined : actions}
    >
      {showDocument && currentWorkflowType === 'policy' ? (
        <PolicyPanel embedded key={workflowRoot} />
      ) : showDocument && currentWorkflowType === 'jev' ? (
        <JevPanel embedded />
      ) : (
        /* 画布 + 正下方的运行日志面板（运行时自动展开；全局底部抽屉只做手动调试） */
        <div className="flex h-full min-h-0 w-full flex-col">
          <div className="flex min-h-0 flex-1">
            <div className="min-w-0 flex-1">
              <CanvasBoundary resetKey={workflowRoot}>
                <div data-testid="flow-canvas-wrap" className="h-full min-h-0">
                  <WorkflowWorkspace
                    tabsOpen={!showStartPage}
                    workflowRoot={workflowRoot}
                    emptyOverlay={<GraphStartPage onOpen={openFromStartPage} />}
                  />
                </div>
              </CanvasBoundary>
            </div>
            <FlowGlobalSettingsDrawer />
          </div>
          {!detachedRunLog && <FlowRunLogPanel />}
        </div>
      )}
    </PanelShell>
  );
}
