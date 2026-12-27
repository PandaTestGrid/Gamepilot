import { lazy, Suspense, useEffect, type ReactNode } from 'react';
import { useWorkspaceModeStore } from '@/stores/workspace-mode.store';
import { useMapDocumentsStore } from '@/stores/map-documents.store';
import { useTargetFollowProjectStore } from '@/stores/target-follow-project.store';
import { useTrainingProjectSelectionStore } from '@/layout/training/training-project-selection.store';
const Training = lazy(() => import('../training/ModelTrainingDialog').then((module) => ({ default: module.ModelTrainingDialog })));
const ExtensionPanelHost = lazy(() => import('@/features/extensions/ExtensionPanelHost').then((module) => ({ default: module.ExtensionPanelHost })));
const MapWorkspace = lazy(() => import('../map/MapWorkspace').then((module) => ({ default: module.MapWorkspace })));
const TargetFollowWorkspace = lazy(() => import('../target-follow/TargetFollowWorkspace').then((module) => ({ default: module.TargetFollowWorkspace })));
import { GraphPane } from '@/layout/graph-pane/GraphPane';
import { AiDocumentPane } from '@/layout/ai/AiDocumentPane';
import { useDockPanelChrome } from '@/layout/docking/DockPanelChrome';
import { DockPanelChromeContext, UNDOCKED_PANEL_CHROME } from '@/layout/docking/dock-panel-chrome-context';
import { aiEditorKey, sameAiEditor } from '@/stores/ui/ai-editor';
import { useDeviceStore } from '@/stores/device.store';
import { useSessionStore } from '@/stores/session.store';
import { useUiStore } from '@/stores/ui.store';
import { extensionPanelKey, useExtensionWorkbench } from '@/features/extensions/extension-workbench.store';

/**
 * 同一个停靠面板里同时挂着多份文档，它们的面板头都会 portal 到同一个标签头。
 * 只有当前文档拥有标签头；其余保持挂载，但把头渲染在自己（隐藏的）槽位里，避免叠出多行标签。
 */
function DockHeaderOwner({ owns, children }: { owns: boolean; children: ReactNode }): ReactNode {
  const chrome = useDockPanelChrome();
  return (
    <DockPanelChromeContext.Provider value={owns ? chrome : UNDOCKED_PANEL_CHROME}>
      {children}
    </DockPanelChromeContext.Provider>
  );
}

/** Document instances stay mounted while their dock slot moves or another tab is active. */
export function HomeEditorPane(): ReactNode {
  const mode = useWorkspaceModeStore((state) => state.mode);

  const trainingDocuments = useTrainingProjectSelectionStore((state) => state.documents);
  const trainingId = useTrainingProjectSelectionStore((state) => state.selectedId);
  const mapDocuments = useMapDocumentsStore((state) => state.documents);
  const mapId = useMapDocumentsStore((state) => state.selectedId);
  const targetDocuments = useTargetFollowProjectStore((state) => state.documents);
  const targetId = useTargetFollowProjectStore((state) => state.projectId);
  const activeId = useDeviceStore((state) => state.activeId);
  const extensionPanels = useExtensionWorkbench((state) => state.panels);
  const extensionActiveKey = useExtensionWorkbench((state) => state.activeKey);
  const root = useSessionStore((state) => state.currentWorkflow?.root ?? '');
  const tabs = useUiStore((state) => state.aiEditorTabs);
  const selected = useUiStore((state) => state.aiEditor);
  const aiActive = useUiStore((state) => state.aiEditorActive);
  const close = useUiStore((state) => state.closeAiEditor);
  const documents = tabs.filter((item) => item.deviceId === activeId && item.root === root);
  const showingAi = aiActive && documents.some((item) => sameAiEditor(selected, item));
  useEffect(() => {
    if (mode === 'training' && trainingDocuments.length === 0) void useTrainingProjectSelectionStore.getState().ensureDocument();
  }, [mode, trainingDocuments.length]);
  useEffect(() => {
    if (mode === 'target-follow' && targetDocuments.length === 0) void useTargetFollowProjectStore.getState().ensureDocument();
  }, [mode, targetDocuments.length]);
  useEffect(() => {
    for (const item of tabs) if (item.deviceId !== activeId) close(item);
  }, [tabs, activeId, close]);
  return (
    <div className="h-full min-h-0">
      {trainingDocuments.map((document) => <div key={document.id} data-testid={`training-document-${document.id}`} className={mode === 'training' && trainingId === document.id ? 'h-full min-h-0' : 'hidden'}>
        <Suspense fallback={null}><Training datasetId={document.id} embedded deviceId={activeId} onClose={() => { void useTrainingProjectSelectionStore.getState().closeDocument(document.id); }} /></Suspense>
      </div>)}
      {targetDocuments.map(document => <div key={document.id} data-testid={`target-follow-document-${document.id}`} className={mode === 'target-follow' && targetId === document.id ? 'h-full min-h-0' : 'hidden'}>
        <Suspense fallback={null}><TargetFollowWorkspace projectId={document.id} active={mode === 'target-follow' && targetId === document.id} /></Suspense>
      </div>)}
      {mapDocuments.map(document => <div key={document.id} data-testid={`map-document-${document.id}`} className={mode === 'map' && mapId === document.id ? 'h-full min-h-0' : 'hidden'}>
        <Suspense fallback={null}><MapWorkspace documentId={document.id} mapId={document.draft ? null : document.id} projectId={document.projectId} active={mode === 'map' && mapId === document.id} /></Suspense>
      </div>)}
      {extensionPanels.filter((item) => item.location !== 'window').map((item) => {
        const key = extensionPanelKey(item.extensionId, item.panel.id);
        const active = mode === 'extension' && extensionActiveKey === key;
        return <div key={key} data-testid={`extension-document-${key}`} className={active ? 'h-full min-h-0' : 'hidden'}>
          <Suspense fallback={null}><ExtensionPanelHost extensionId={item.extensionId} panelId={item.panel.id} registerForAgent={active} /></Suspense>
        </div>;
      })}
      <div className={showingAi || mode ? 'hidden' : 'h-full min-h-0'}>
        {/* 工作流面板在 AI 文档显示时把停靠标签头让给 AI 面板；项目模式下它仍是唯一的标签头。 */}
        <DockHeaderOwner owns={mode !== null || !showingAi}>
          <GraphPane detachedRunLog />
        </DockHeaderOwner>
      </div>
      {documents.map((document) => {
        const active = !mode && showingAi && sameAiEditor(selected, document);
        return (
          <div
            key={aiEditorKey(document)}
            data-testid="ai-document-slot"
            className={active ? 'h-full min-h-0' : 'hidden'}
          >
            <DockHeaderOwner owns={active}>
              <AiDocumentPane deviceId={document.deviceId} label={document.label} active={active} />
            </DockHeaderOwner>
          </div>
        );
      })}
    </div>
  );
}
