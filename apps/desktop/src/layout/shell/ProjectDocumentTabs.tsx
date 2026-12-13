import { Crosshair, GraduationCap, Map as MapIcon, Puzzle } from 'lucide-react';
import { type ReactNode } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useWorkspaceModeStore } from '@/stores/workspace-mode.store';
import { useMapDocumentsStore } from '@/stores/map-documents.store';
import { useTargetFollowProjectStore } from '@/stores/target-follow-project.store';
import { useTrainingProjectSelectionStore } from '@/layout/training/training-project-selection.store';
import { extensionPanelKey, useExtensionWorkbench } from '@/features/extensions/extension-workbench.store';
import type { ProjectDocumentsState } from '@/stores/project-documents';
import { PanelTab } from './PanelTabBar';

/** Project tabs share shell chrome, while each domain owns selection and durable close. */
export function ProjectDocumentTabs(): ReactNode {
  const mode = useWorkspaceModeStore((state) => state.mode);
  const training = useTrainingProjectSelectionStore(useShallow(state => ({
    documents: state.documents, selectedId: state.selectedId, closingIds: state.closingIds,
    request: state.request, closeDocument: state.closeDocument,
  })));
  const projectDocuments = (state: ProjectDocumentsState) => ({
    documents: state.documents, projectId: state.projectId, closingIds: state.closingIds,
    requestProject: state.requestProject, closeDocument: state.closeDocument,
  });
  const targetFollow = useTargetFollowProjectStore(useShallow(projectDocuments));
  const map = useMapDocumentsStore(useShallow(state => ({
    documents: state.documents, selectedId: state.selectedId, closingIds: state.closingIds,
    select: state.select, closeDocument: state.closeDocument,
  })));
  const extensions = useExtensionWorkbench(useShallow(state => ({
    panels: state.panels, activeKey: state.activeKey, activate: state.activate, close: state.close,
  })));
  return <>
    {training.documents.map(document => (
      <PanelTab
        key={`training:${document.id}`}
        active={mode === 'training' && training.selectedId === document.id}
        label={document.name}
        busy={training.closingIds.includes(document.id)}
        icon={<GraduationCap className="size-3.5" />}
        fullTitle={`模型训练 · ${document.name}`}
        closeTitle={`关闭训练项目 ${document.name}`}
        onSelect={() => { void training.request(document.id); }}
        onClose={() => { void training.closeDocument(document.id); }}
      />
    ))}
    {targetFollow.documents.map(document => (
      <PanelTab
        key={`target-follow:${document.id}`}
        active={mode === 'target-follow' && targetFollow.projectId === document.id}
        label={document.name}
        busy={targetFollow.closingIds.includes(document.id)}
        icon={<Crosshair className="size-3.5" />}
        fullTitle={`目标跟随 · ${document.name}`}
        closeTitle={`关闭目标跟随项目 ${document.name}`}
        onSelect={() => { void targetFollow.requestProject(document.id, document.name); }}
        onClose={() => { void targetFollow.closeDocument(document.id); }}
      />
    ))}
    {map.documents.map(document => (
      <PanelTab
        key={`map:${document.id}`}
        active={mode === 'map' && map.selectedId === document.id}
        label={document.name}
        busy={map.closingIds.includes(document.id)}
        icon={<MapIcon className="size-3.5" />}
        fullTitle={`地图 · ${document.name}`}
        closeTitle={`关闭地图 ${document.name}`}
        onSelect={() => { map.select(document.id); }}
        onClose={() => { void map.closeDocument(document.id); }}
      />
    ))}
    {extensions.panels.filter(item => item.location !== 'window').map(item => {
      const key = extensionPanelKey(item.extensionId, item.panel.id);
      return <PanelTab
        key={`extension:${key}`}
        active={mode === 'extension' && extensions.activeKey === key}
        label={item.panel.title}
        icon={<Puzzle className="size-3.5" />}
        fullTitle={`扩展 · ${item.panel.title}`}
        closeTitle={`关闭 ${item.panel.title}`}
        onSelect={() => extensions.activate(item.extensionId, item.panel.id)}
        onClose={() => extensions.close(item.extensionId, item.panel.id)}
      />;
    })}
  </>;
}
