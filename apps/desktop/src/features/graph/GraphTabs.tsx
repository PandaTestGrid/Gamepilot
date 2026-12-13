/**
 * 中间栏工作流标签（IDE 式）：点标签 = 切换文档；✕ 只关界面不删文件。
 * 每个标签可以独立运行；点标签 = `switchWorkflow`。
 *
 * AI 识别器是同一排里的另一份文档：点工作流标签只是把它退到后台（不卸载、不丢现场），
 * 点 `AI 识别 · xxx` 标签再切回来；✕ 才是关掉它。
 */
import { type ReactNode, useEffect, useState } from 'react';
import { ProjectDocumentTabs } from '@/layout/shell/ProjectDocumentTabs';
import { useWorkspaceModeStore } from '@/stores/workspace-mode.store';
import { useMapDocumentsStore } from '@/stores/map-documents.store';
import { useTargetFollowProjectStore } from '@/stores/target-follow-project.store';
import { useTrainingProjectSelectionStore } from '@/layout/training/training-project-selection.store';

import { taskName } from '@/lib/workflow/task-name';
import { PanelTab, PanelTabList } from '@/layout/shell/PanelTabBar';
import { WorkflowTypeIcon } from '@/layout/shell/WorkflowTypeIcon';
import { jumpToDevice } from '@/lib/flow/jump-to-run';
import { useLiveWorkflow, useRunningDevicesForWorkflow } from '@/lib/hooks/useLiveWorkflow';
import { workflowTypeOf, type WorkflowType } from '@/lib/workflow/workflow-type';
import { cachedWorkflowType } from '@/lib/workflow/workflow-type-cache';
import { useDeviceStore } from '@/stores/device.store';
import { useLibraryStore } from '@/stores/library.store';
import { useSessionStore } from '@/stores/session.store';
import { useUiStore, workflowRootKey } from '@/stores/ui.store';
import { aiEditorKey, sameAiEditor } from '@/stores/ui/ai-editor';

const CLOSE_HINT = '关闭这个标签（只是关掉界面，文件还在）';
const CLOSE_LIVE_HINT = '关闭这个标签（正在运行，会先确认）';

export function GraphTabs({ extraDocuments = 0 }: { readonly extraDocuments?: number } = {}): ReactNode {
  const mode = useWorkspaceModeStore((state) => state.mode);
  const mapDocuments = useMapDocumentsStore((state) => state.documents);
  const targetDocuments = useTargetFollowProjectStore((state) => state.documents);
  const trainingDocuments = useTrainingProjectSelectionStore((state) => state.documents);
  const openWorkflowTabs = useUiStore((state) => state.openWorkflowTabs);
  const closeWorkflowTab = useUiStore((state) => state.closeWorkflowTab);
  const aiEditor = useUiStore((state) => state.aiEditor);
  const aiEditorTabs = useUiStore((state) => state.aiEditorTabs);
  const aiEditorActive = useUiStore((state) => state.aiEditorActive);
  const closeAiEditor = useUiStore((state) => state.closeAiEditor);
  const activateAiEditor = useUiStore((state) => state.activateAiEditor);
  const activateWorkflowDocument = useUiStore((state) => state.activateWorkflowDocument);
  const activeId = useDeviceStore((state) => state.activeId);
  const currentWorkflow = useSessionStore((state) => state.currentWorkflow);
  const currentRoot = currentWorkflow?.root ?? '';
  const workflowItems = useLibraryStore((state) => state.workflows);
  /**
   * 每个工作流标签按它的类型给图标（像代码编辑器按文件类型上图标）。
   * 当前标签优先用引擎回的 `currentWorkflow.type`：切工作区后列表可能还没刷新，
   * 不能先闪一个「流程」图标。
   */
  const typeOf = (root: string): WorkflowType => {
    const item = workflowItems.find((entry) => workflowRootKey(entry.root) === workflowRootKey(root));
    const engineType =
      workflowRootKey(root) === workflowRootKey(currentRoot) ? currentWorkflow?.type : undefined;
    const declared = engineType || item?.type;
    // 列表还没刷新的旧标签：用上次记住的类型，别闪成「流程」图标。
    return declared ? workflowTypeOf(declared) : (cachedWorkflowType(root) ?? 'flow');
  };
  /** 标签和内容槽使用相同范围，不能选中没有挂载的其他工作流文档。 */
  const aiDocuments = aiEditorTabs.filter((item) => item.deviceId === activeId && item.root === currentRoot);
  const aiDocumentActive = aiEditorActive && aiDocuments.some((document) => sameAiEditor(aiEditor, document));
  const switching = useSessionStore((state) => state.switchingWorkflow);
  const switchingRoot = useSessionStore((state) => state.switchingWorkflowRoot);
  const switchWorkflow = useSessionStore((state) => state.switchWorkflow);
  const [confirmingRoot, setConfirmingRoot] = useState('');

  useEffect(() => {
    if (!confirmingRoot) {
      return;
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setConfirmingRoot('');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [confirmingRoot]);

  // 标签条只装**打开的文档**（工作流 / AI 识别）；没有文档就整条不渲染，
  // 不再有「策略」「Jev」这种固定按钮：编辑器由文档类型决定，跟着文件走。
  if (openWorkflowTabs.length === 0 && aiDocuments.length === 0 && trainingDocuments.length === 0 && mapDocuments.length === 0 && targetDocuments.length === 0 && extraDocuments === 0) {
    return null;
  }

  const closeTab = (root: string): void => {
    const tabs = useUiStore.getState().openWorkflowTabs;
    const index = tabs.indexOf(root);
    const closingCurrent = root === useSessionStore.getState().currentWorkflow?.root;
    const neighbour = tabs[index + 1] ?? tabs[index - 1];
    setConfirmingRoot('');
    closeWorkflowTab(root);
    if (closingCurrent && neighbour) {
      void switchWorkflow(neighbour);
    }
  };

  return (
    <PanelTabList>
      {openWorkflowTabs.map((root) => (
        <GraphTab
          key={root}
          root={root}
          type={typeOf(root)}
          active={!mode && root === currentRoot && !aiDocumentActive}
          switching={switching && (switchingRoot ? root === switchingRoot : root === currentRoot)}
          confirming={confirmingRoot === root}
          onSelect={() => {
            setConfirmingRoot('');
            useWorkspaceModeStore.getState().close();
            // 只切标签，不关 AI 文档：它退到后台，下次点回来现场还在。
            if (aiDocumentActive) {
              activateWorkflowDocument();
            }
            if (root !== currentRoot) {
              void switchWorkflow(root);
            }
          }}
          onRequestClose={(live) => {
            if (live && confirmingRoot !== root) {
              setConfirmingRoot(root);
              return;
            }
            closeTab(root);
          }}
          onCancelClose={() => setConfirmingRoot('')}
        />
      ))}
      {aiDocuments.map((document) => {
        const active = !mode && aiDocumentActive && sameAiEditor(aiEditor, document);
        return (
          <PanelTab
            key={aiEditorKey(document)}
            active={active}
            label={`AI 识别 · ${document.label ?? '新建'}`}
            fullTitle="AI 识别编辑器"
            closeTitle="关闭 AI 识别编辑器（回到工作流）"
            onSelect={() => { useWorkspaceModeStore.getState().close(); activateAiEditor(document); }}
            onClose={() => closeAiEditor(document)}
          />
        );
      })}
      <ProjectDocumentTabs />
    </PanelTabList>
  );
}

function GraphTab({
  root,
  type,
  active,
  switching,
  confirming,
  onSelect,
  onRequestClose,
  onCancelClose,
}: {
  root: string;
  /** 工作流类型 → 标签图标 */
  type: WorkflowType;
  active: boolean;
  switching: boolean;
  confirming: boolean;
  onSelect: () => void;
  onRequestClose: (live: boolean) => void;
  onCancelClose: () => void;
}): ReactNode {
  const live = useLiveWorkflow(root);
  const runners = useRunningDevicesForWorkflow(root);
  const activeId = useDeviceStore((state) => state.activeId);
  const liveHint = runners.length ? `运行中 · ${runners.map((runner) => runner.name).join('、')}` : undefined;
  return (
    <PanelTab
      active={active}
      label={taskName(root)}
      icon={<WorkflowTypeIcon type={type} />}
      fullTitle={root}
      closeTitle={live ? CLOSE_LIVE_HINT : CLOSE_HINT}
      busy={switching}
      live={live}
      liveHint={liveHint}
      confirming={confirming}
      onSelect={() => {
        onSelect();
        const preferred = runners.find((runner) => runner.id === activeId) ?? runners[0];
        if (preferred) {
          jumpToDevice(preferred.id);
        }
      }}
      onClose={() => onRequestClose(live)}
      onCancelClose={onCancelClose}
    />
  );
}
