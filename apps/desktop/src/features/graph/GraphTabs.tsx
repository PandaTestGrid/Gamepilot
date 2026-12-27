/**
 * 中间栏工作流标签（IDE 式）：点标签 = 切换文档；✕ 只关界面不删文件。
 * 每个标签可以独立运行；点标签 = `switchWorkflow`。
 *
 * AI 识别器是同一排里的另一份文档：点工作流标签只是把它退到后台（不卸载、不丢现场），
 * 点 `AI 识别 · xxx` 标签再切回来；✕ 才是关掉它。
 */
import { type ReactNode, useEffect, useRef, useState } from 'react';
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
import { isTauriEnv, openWorkflowWindow } from '@/lib/window/windows';
import { useToastStore } from '@/stores/toast.store';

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
  const detaching = useRef(new Set<string>());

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

  const detachWorkflow = async (root: string): Promise<void> => {
    if (!isTauriEnv() || detaching.current.has(root)) {
      return;
    }
    detaching.current.add(root);
    const ui = useUiStore.getState();
    const session = useSessionStore.getState();
    const tabs = ui.openWorkflowTabs;
    const index = tabs.indexOf(root);
    const neighbour = tabs[index + 1] ?? tabs[index - 1];
    const isCurrent = root === (session.currentWorkflow?.root ?? '');
    let switchedAway = false;
    try {
      if (isCurrent && neighbour) {
        await session.switchWorkflow(neighbour);
        switchedAway = true;
      }
      await openWorkflowWindow(root, taskName(root), useDeviceStore.getState().activeId);
      useUiStore.getState().closeWorkflowTab(root);
      if (isCurrent && !neighbour) {
        useUiStore.setState({ startPageOpen: true });
      }
    } catch (error) {
      if (switchedAway) {
        void session.switchWorkflow(root);
      }
      useToastStore.getState().push(
        `拆出独立窗口失败：${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      detaching.current.delete(root);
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
          onDetach={() => {
            void detachWorkflow(root);
          }}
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
  onDetach,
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
  onDetach: () => void;
}): ReactNode {
  const live = useLiveWorkflow(root);
  const runners = useRunningDevicesForWorkflow(root);
  const activeId = useDeviceStore((state) => state.activeId);
  const liveHint = runners.length ? `运行中 · ${runners.map((runner) => runner.name).join('、')}` : undefined;
  const dragCleanup = useRef<(() => void) | null>(null);
  const suppressSelect = useRef(false);
  useEffect(
    () => () => {
      dragCleanup.current?.();
    },
    [],
  );
  const onLabelPointerDown = (event: React.PointerEvent<HTMLButtonElement>): void => {
    if (event.button !== 0 || !isTauriEnv() || confirming) {
      return;
    }
    const target = event.currentTarget;
    const list = target.closest('[role="tablist"]')?.getBoundingClientRect() ?? null;
    const startX = event.clientX;
    const startY = event.clientY;
    const pointerId = event.pointerId;
    let dragging = false;
    let ghost: HTMLElement | null = null;
    try {
      target.setPointerCapture(pointerId);
    } catch {
      /* 浏览器测试环境没有 pointer capture */
    }
    function onMove(move: PointerEvent): void {
      if (!dragging && Math.hypot(move.clientX - startX, move.clientY - startY) > 6) {
        dragging = true;
        document.body.style.cursor = 'grabbing';
        document.body.style.userSelect = 'none';
        target.style.opacity = '0.65';
        const source = target.closest<HTMLElement>('[role="tab"]');
        if (source) {
          const title = source.querySelector<HTMLElement>('button[role="presentation"]');
          ghost = document.createElement('div');
          ghost.className =
            'workflow-tab-ghost pointer-events-none fixed z-[9999] flex h-7 items-center gap-1 rounded-sm border border-line bg-panel px-2.5 text-badge text-fg';
          ghost.innerHTML = title?.innerHTML || taskName(root);
          ghost.style.position = 'fixed';
          ghost.style.left = `${move.clientX}px`;
          ghost.style.top = `${move.clientY}px`;
          ghost.style.width = `${source.getBoundingClientRect().width}px`;
          ghost.style.height = '28px';
          ghost.style.boxSizing = 'border-box';
          ghost.style.pointerEvents = 'none';
          ghost.style.zIndex = '9999';
          ghost.style.opacity = '0.82';
          ghost.style.transform = 'translate(-10px, 8px)';
          ghost.style.boxShadow = '0 6px 18px rgb(0 0 0 / 0.35)';
          ghost.style.borderRadius = '3px';
          document.body.appendChild(ghost);
        }
      }
      if (ghost) {
        ghost.style.left = `${move.clientX}px`;
        ghost.style.top = `${move.clientY}px`;
      }
      if (
        dragging &&
        (move.clientX < 0 ||
          move.clientY < 0 ||
          move.clientX > window.innerWidth ||
          move.clientY > window.innerHeight)
      ) {
        cleanup();
        suppressSelect.current = true;
        window.setTimeout(() => {
          suppressSelect.current = false;
        }, 0);
        onDetach();
        return;
      }
      if (dragging && list && move.clientY >= list.top - 6 && move.clientY <= list.bottom + 6) {
        const element = document.elementFromPoint(move.clientX, move.clientY);
        const targetTab = element?.closest<HTMLElement>('[data-workflow-root]');
        const targetRoot = targetTab?.dataset.workflowRoot;
        if (targetRoot && workflowRootKey(targetRoot) !== workflowRootKey(root)) {
          useUiStore.getState().reorderWorkflowTabs(root, targetRoot);
        }
      }
    }
    function onUp(up: PointerEvent): void {
      cleanup();
      if (!dragging) {
        return;
      }
      suppressSelect.current = true;
      window.setTimeout(() => {
        suppressSelect.current = false;
      }, 0);
      const outside =
        !list ||
        up.clientX < list.left - 24 ||
        up.clientX > list.right + 24 ||
        up.clientY < list.top - 12 ||
        up.clientY > list.bottom + 12;
      if (outside) {
        onDetach();
      }
    }
    function onCancel(): void {
      cleanup();
    }
    function onLeave(): void {
      if (!dragging) {
        return;
      }
      cleanup();
      suppressSelect.current = true;
      window.setTimeout(() => {
        suppressSelect.current = false;
      }, 0);
      onDetach();
    }
    function cleanup(): void {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      document.documentElement.removeEventListener('pointerleave', onLeave);
      try {
        target.releasePointerCapture(pointerId);
      } catch {
        /* ignore */
      }
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      target.style.opacity = '';
      ghost?.remove();
      ghost = null;
      dragCleanup.current = null;
    }
    dragCleanup.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    document.documentElement.addEventListener('pointerleave', onLeave);
  };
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
        if (suppressSelect.current) {
          return;
        }
        onSelect();
        const preferred = runners.find((runner) => runner.id === activeId) ?? runners[0];
        if (preferred) {
          jumpToDevice(preferred.id);
        }
      }}
      onClose={() => onRequestClose(live)}
      onCancelClose={onCancelClose}
      onLabelPointerDown={onLabelPointerDown}
      dataWorkflowRoot={root}
    />
  );
}
