import { create } from 'zustand';
import { listNavProjects } from '@/lib/rpc/nav-project';
import { messageOf } from '@/lib/errors';
import { useWorkspaceModeStore, type WorkspaceMode } from '@/stores/workspace-mode.store';

type DocumentGuard = { close: () => Promise<boolean> };
export interface ProjectDocument { id: string; name: string }
export interface ProjectDocumentsState {
  readonly projectId: string;
  readonly documents: ProjectDocument[];
  readonly documentGuards: Record<string, DocumentGuard>;
  readonly closingIds: string[];
  readonly error: string;
  readonly requestProject: (projectId: string, name?: string) => Promise<boolean>;
  readonly ensureDocument: () => Promise<void>;
  readonly closeDocument: (projectId: string) => Promise<boolean>;
  readonly registerDocument: (projectId: string, guard: DocumentGuard) => () => void;
}

/**
 * Project documents of a workspace family. Open projects keep independent editor
 * instances; only closing consults the document's save guard.
 */
export function createProjectDocumentStore(mode: Extract<WorkspaceMode, 'target-follow'>) {
  return create<ProjectDocumentsState>((set, get) => ({
    projectId: 'default', documents: [], documentGuards: {}, closingIds: [], error: '',
    ensureDocument: async () => {
      if (get().documents.length) return;
      try {
        const { projects } = await listNavProjects(mode);
        if (get().documents.length || useWorkspaceModeStore.getState().mode !== mode) return;
        const project = projects.find(item => item.id === get().projectId) ?? projects[0];
        if (project) await get().requestProject(project.id, project.name);
      } catch (cause) { set({ error: messageOf(cause) }); }
    },
    requestProject: (projectId, name) => {
      const current = get();
      if (current.closingIds.includes(projectId)) return Promise.resolve(false);
      const existing = current.documents.find(item => item.id === projectId);
      set({ projectId, error: '', documents: existing ? current.documents : [...current.documents, { id: projectId, name: name ?? projectId }] });
      useWorkspaceModeStore.getState().open(mode);
      return Promise.resolve(true);
    },
    closeDocument: async (projectId) => {
      if (get().closingIds.includes(projectId)) return false;
      if (!get().documents.some(item => item.id === projectId)) return true;
      set(state => ({ closingIds: [...state.closingIds, projectId], error: '' }));
      try {
        const guard = get().documentGuards[projectId];
        if (guard && !(await guard.close())) return false;
        set(state => {
          const index = state.documents.findIndex(item => item.id === projectId);
          const documents = state.documents.filter(item => item.id !== projectId);
          return { documents, projectId: state.projectId === projectId ? (documents[index] ?? documents[index - 1])?.id ?? 'default' : state.projectId };
        });
        if (!get().documents.length && useWorkspaceModeStore.getState().mode === mode) useWorkspaceModeStore.getState().close();
        return true;
      } catch (cause) { set({ error: messageOf(cause) }); return false; }
      finally { set(state => ({ closingIds: state.closingIds.filter(id => id !== projectId) })); }
    },
    registerDocument: (projectId, guard) => {
      set(state => ({ documentGuards: { ...state.documentGuards, [projectId]: guard } }));
      return () => {
        if (get().documentGuards[projectId] !== guard) return;
        set(state => { const guards = { ...state.documentGuards }; delete guards[projectId]; return { documentGuards: guards }; });
      };
    },
  }));
}
