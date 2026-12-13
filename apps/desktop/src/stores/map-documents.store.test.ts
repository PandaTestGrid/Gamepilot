import { beforeEach, expect, it, vi } from 'vitest';
import { useMapDocumentsStore as store } from './map-documents.store';
import { useWorkspaceModeStore as workspace } from './workspace-mode.store';

beforeEach(() => { store.setState(store.getInitialState()); workspace.setState({ mode: null }); });

it('opens each map as its own document and reveals an open one instead of duplicating it', () => {
  store.getState().openMap({ id: 'm1', name: '蒙德' });
  store.getState().openMap({ id: 'm2', name: '璃月', projectId: 'p' });
  store.getState().openMap({ id: 'm1', name: '蒙德' });
  expect(store.getState().documents).toEqual([
    { id: 'm1', name: '蒙德', projectId: 'default', draft: false },
    { id: 'm2', name: '璃月', projectId: 'p', draft: false },
  ]);
  expect(store.getState().selectedId).toBe('m1');
  expect(workspace.getState().mode).toBe('map');
});
it('a draft becomes a real map in the same tab and bumps the list revision', () => {
  const id = store.getState().openDraft();
  expect(store.getState().documents[0]).toMatchObject({ id, name: '新地图', draft: true });
  const revision = store.getState().revision;
  store.getState().promoteDraft(id, { id: 'm9', name: '新大陆' });
  expect(store.getState().documents).toEqual([{ id: 'm9', name: '新大陆', projectId: 'default', draft: false }]);
  expect(store.getState().selectedId).toBe('m9');
  expect(store.getState().revision).toBe(revision + 1);
});
it('promoting into an already open map keeps one tab for it', () => {
  store.getState().openMap({ id: 'm1', name: '蒙德' });
  const id = store.getState().openDraft();
  store.getState().promoteDraft(id, { id: 'm1', name: '蒙德' });
  expect(store.getState().documents.map(item => item.id)).toEqual(['m1']);
  expect(store.getState().selectedId).toBe('m1');
});
it('renames a tab only when the name changes', () => {
  store.getState().openMap({ id: 'm1', name: '蒙德' });
  const revision = store.getState().revision;
  store.getState().renameDocument('m1', '蒙德');
  expect(store.getState().revision).toBe(revision);
  store.getState().renameDocument('m1', '蒙德城');
  expect(store.getState().documents[0]!.name).toBe('蒙德城');
});
it('waits for the per-document guard and selects the neighbour only after it agrees', async () => {
  store.getState().openMap({ id: 'a', name: '甲' }); store.getState().openMap({ id: 'b', name: '乙' });
  let finish!: (value: boolean) => void;
  store.getState().registerDocument('b', { close: () => new Promise(resolve => { finish = resolve; }) });
  const closing = store.getState().closeDocument('b');
  expect(await store.getState().closeDocument('b')).toBe(false);
  expect(store.getState().documents).toHaveLength(2);
  finish(true); expect(await closing).toBe(true);
  expect(store.getState().selectedId).toBe('a');
});
it('keeps the document when the guard refuses or fails', async () => {
  store.getState().openMap({ id: 'a', name: '甲' });
  store.getState().registerDocument('a', { close: () => Promise.resolve(false) });
  expect(await store.getState().closeDocument('a')).toBe(false);
  store.getState().registerDocument('a', { close: () => Promise.reject(new Error('保存失败')) });
  expect(await store.getState().closeDocument('a')).toBe(false);
  expect(store.getState().documents).toHaveLength(1); expect(store.getState().error).toBe('保存失败');
});
it('closing the last map leaves the workspace', async () => {
  store.getState().openMap({ id: 'a', name: '甲' });
  const guard = vi.fn().mockResolvedValue(true);
  store.getState().registerDocument('a', { close: guard });
  expect(await store.getState().closeDocument('a')).toBe(true);
  expect(store.getState().selectedId).toBeNull();
  expect(workspace.getState().mode).toBeNull();
});
