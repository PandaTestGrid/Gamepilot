import { create } from 'zustand';
import { createTrainingDataset, listTrainingDatasets, type TrainingDataset } from '@/lib/rpc/training-datasets';
import { messageOf } from '@/lib/errors';
import { useWorkspaceModeStore } from '@/stores/workspace-mode.store';

export interface TrainingProjectDocument { id: string; name: string }
type ProjectActions = { select: (id: string) => Promise<void>; create: () => Promise<void>; retry: () => void };
type DocumentActions = { close: () => Promise<boolean> };
interface TrainingProjectSelectionState {
  rows: TrainingDataset[];
  selectedId: string | null;
  documents: TrainingProjectDocument[];
  documentActions: Record<string, DocumentActions>;
  closingIds: string[];
  busy: boolean;
  pending: boolean;
  creating: boolean;
  error: string;
  actions: ProjectActions | null;
  publish: (state: Pick<TrainingProjectSelectionState, 'rows' | 'selectedId' | 'busy' | 'error'>) => void;
  register: (actions: ProjectActions) => () => void;
  request: (id?: string) => Promise<void>;
  refresh: () => Promise<void>;
  ensureDocument: () => Promise<void>;
  createProject: (name: string) => Promise<void>;
  cancelCreate: () => void;
  registerDocument: (id: string, actions: DocumentActions) => () => void;
  closeDocument: (id: string) => Promise<boolean>;
}

/** Project metadata is global; each open editor owns its media, annotations and close guard. */
export const useTrainingProjectSelectionStore = create<TrainingProjectSelectionState>((set, get) => ({
  rows: [], selectedId: null, documents: [], documentActions: {}, closingIds: [], busy: true, pending: false, creating: false, error: '', actions: null,
  publish: (state) => set(state),
  register: (actions) => {
    set({ actions });
    return () => {
      if (get().actions === actions) set({ actions: null, busy: false, pending: false });
    };
  },
  refresh: async () => {
    set({ busy: true, error: '' });
    try {
      const { datasets } = await listTrainingDatasets();
      set(state => ({ rows: datasets, documents: state.documents.map(doc => ({ ...doc, name: datasets.find(row => row.id === doc.id)?.name ?? doc.name })) }));
    } catch (error) { set({ error: messageOf(error) }); }
    finally { set({ busy: false }); }
  },
  ensureDocument: async () => {
    if (get().documents.length) return;
    if (!get().rows.length) await get().refresh();
    if (get().documents.length || useWorkspaceModeStore.getState().mode !== 'training') return;
    let previous: string | null = null;
    try { previous = localStorage.getItem('gamepilot.training.lastDataset'); } catch { /* Optional storage. */ }
    const row = get().rows.find(item => item.id === previous) ?? get().rows[0];
    if (row) await get().request(row.id);
  },
  request: async (id) => {
    const { actions, busy, pending, selectedId } = get();
    // Compatibility for a single embedded editor; explicit documents never register this owner.
    if (actions) {
      if (busy || pending || (id !== undefined && id === selectedId)) return;
      set({ pending: true, error: '' });
      try { await (id === undefined ? actions.create() : actions.select(id)); }
      catch (error) { set({ error: messageOf(error) }); }
      finally { set({ pending: false }); }
      return;
    }
    if (id === undefined) { set({ creating: true, error: '' }); return; }
    const row = get().rows.find(item => item.id === id) ?? get().documents.find(item => item.id === id);
    if (!row || get().closingIds.includes(id)) return;
    set(state => ({ selectedId: id, error: '', documents: state.documents.some(doc => doc.id === id) ? state.documents : [...state.documents, { id, name: row.name }] }));
    try { localStorage.setItem('gamepilot.training.lastDataset', id); } catch { /* Optional storage. */ }
    useWorkspaceModeStore.getState().open('training');
  },
  createProject: async (name) => {
    const result = await createTrainingDataset(name);
    set(state => ({ rows: [...state.rows, { ...result, images: 0, boxes: 0 }], creating: false }));
    await get().request(result.id);
  },
  cancelCreate: () => set({ creating: false }),
  registerDocument: (id, actions) => {
    set(state => ({ documentActions: { ...state.documentActions, [id]: actions } }));
    return () => {
      if (get().documentActions[id] !== actions) return;
      set(state => { const next = { ...state.documentActions }; delete next[id]; return { documentActions: next }; });
    };
  },
  closeDocument: async (id) => {
    if (get().closingIds.includes(id)) return false;
    if (!get().documents.some(doc => doc.id === id)) return true;
    set(state => ({ closingIds: [...state.closingIds, id], error: '' }));
    try {
      const actions = get().documentActions[id];
      if (actions && !(await actions.close())) return false;
      set(state => {
        const index = state.documents.findIndex(doc => doc.id === id);
        const documents = state.documents.filter(doc => doc.id !== id);
        return { documents, selectedId: state.selectedId === id ? (documents[index] ?? documents[index - 1])?.id ?? null : state.selectedId };
      });
      if (!get().documents.length && useWorkspaceModeStore.getState().mode === 'training') useWorkspaceModeStore.getState().close();
      return true;
    } catch (error) { set({ error: messageOf(error) }); return false; }
    finally { set(state => ({ closingIds: state.closingIds.filter(item => item !== id) })); }
  },
}));
