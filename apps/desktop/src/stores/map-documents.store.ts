import { create } from 'zustand';
import { messageOf } from '@/lib/errors';
import { useWorkspaceModeStore } from '@/stores/workspace-mode.store';

type DocumentGuard = { close: () => Promise<boolean> };
/** 一份地图文档就是一张地图；`draft` 是还没创建出来的新地图。 */
export interface MapDocument { readonly id: string; readonly name: string; readonly projectId: string; readonly draft: boolean }
export interface MapRef { readonly id: string; readonly name: string; readonly projectId?: string }

interface MapDocumentsState {
  readonly selectedId: string | null;
  readonly documents: MapDocument[];
  readonly documentGuards: Record<string, DocumentGuard>;
  readonly closingIds: string[];
  readonly error: string;
  /** Bumped when the set of maps or their names change, so the sidebar list reloads. */
  readonly revision: number;
  readonly select: (id: string) => boolean;
  readonly openMap: (map: MapRef) => boolean;
  /** Opens an empty document for a map that does not exist yet. */
  readonly openDraft: () => string;
  /** The draft became a real map: the same tab now shows it. */
  readonly promoteDraft: (draftId: string, map: MapRef) => void;
  readonly renameDocument: (id: string, name: string) => void;
  readonly closeDocument: (id: string) => Promise<boolean>;
  readonly registerDocument: (id: string, guard: DocumentGuard) => () => void;
}

const DEFAULT_PROJECT = 'default';
let draftCounter = 0;

/** Open maps keep independent editor instances; only closing consults the document's save guard. */
export const useMapDocumentsStore = create<MapDocumentsState>((set, get) => ({
  selectedId: null, documents: [], documentGuards: {}, closingIds: [], error: '', revision: 0,
  select: (id) => {
    if (!get().documents.some(item => item.id === id) || get().closingIds.includes(id)) return false;
    set({ selectedId: id, error: '' });
    useWorkspaceModeStore.getState().open('map');
    return true;
  },
  openMap: (map) => {
    if (get().closingIds.includes(map.id)) return false;
    if (!get().documents.some(item => item.id === map.id)) {
      set(state => ({ documents: [...state.documents, { id: map.id, name: map.name, projectId: map.projectId ?? DEFAULT_PROJECT, draft: false }] }));
    }
    return get().select(map.id);
  },
  openDraft: () => {
    const id = `draft-${++draftCounter}`;
    set(state => ({ documents: [...state.documents, { id, name: '新地图', projectId: DEFAULT_PROJECT, draft: true }] }));
    get().select(id);
    return id;
  },
  promoteDraft: (draftId, map) => set(state => {
    const existing = state.documents.some(item => item.id === map.id);
    const documents = existing
      ? state.documents.filter(item => item.id !== draftId)
      : state.documents.map(item => item.id === draftId ? { id: map.id, name: map.name, projectId: map.projectId ?? item.projectId, draft: false } : item);
    const guards = { ...state.documentGuards }; delete guards[draftId];
    return { documents, documentGuards: guards, selectedId: state.selectedId === draftId ? map.id : state.selectedId, revision: state.revision + 1 };
  }),
  renameDocument: (id, name) => {
    const document = get().documents.find(item => item.id === id);
    if (!document || document.name === name) return;
    set(state => ({ documents: state.documents.map(item => item.id === id ? { ...item, name } : item), revision: state.revision + 1 }));
  },
  closeDocument: async (id) => {
    if (get().closingIds.includes(id)) return false;
    if (!get().documents.some(item => item.id === id)) return true;
    set(state => ({ closingIds: [...state.closingIds, id], error: '' }));
    try {
      const guard = get().documentGuards[id];
      if (guard && !(await guard.close())) return false;
      set(state => {
        const index = state.documents.findIndex(item => item.id === id);
        const documents = state.documents.filter(item => item.id !== id);
        return { documents, selectedId: state.selectedId === id ? (documents[index] ?? documents[index - 1])?.id ?? null : state.selectedId };
      });
      if (!get().documents.length && useWorkspaceModeStore.getState().mode === 'map') useWorkspaceModeStore.getState().close();
      return true;
    } catch (cause) { set({ error: messageOf(cause) }); return false; }
    finally { set(state => ({ closingIds: state.closingIds.filter(item => item !== id) })); }
  },
  registerDocument: (id, guard) => {
    set(state => ({ documentGuards: { ...state.documentGuards, [id]: guard } }));
    return () => {
      if (get().documentGuards[id] !== guard) return;
      set(state => { const guards = { ...state.documentGuards }; delete guards[id]; return { documentGuards: guards }; });
    };
  },
}));
