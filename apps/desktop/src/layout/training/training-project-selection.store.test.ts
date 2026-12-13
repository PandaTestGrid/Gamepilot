import { beforeEach, expect, it, vi } from 'vitest';
import { useTrainingProjectSelectionStore as store } from './training-project-selection.store';
import { useWorkspaceModeStore } from '@/stores/workspace-mode.store';
const api = vi.hoisted(() => ({ list: vi.fn(), create: vi.fn() }));
vi.mock('@/lib/rpc/training-datasets', () => ({ listTrainingDatasets: api.list, createTrainingDataset: api.create }));
const rows = [{ id: 'a', name: '甲', images: 0, boxes: 0 }, { id: 'b', name: '乙', images: 0, boxes: 0 }];
beforeEach(() => {
  vi.clearAllMocks(); localStorage.clear(); store.setState(store.getInitialState());
  useWorkspaceModeStore.setState({ mode: null }); api.list.mockResolvedValue({ datasets: rows });
});
it('opens distinct named documents and reveals existing tabs without duplicates or save dependency', async () => {
  await store.getState().refresh();
  await store.getState().request('a');
  const close = vi.fn().mockResolvedValue(false); store.getState().registerDocument('a', { close });
  await store.getState().request('b'); await store.getState().request('a');
  expect(store.getState().documents).toEqual([{ id: 'a', name: '甲' }, { id: 'b', name: '乙' }]);
  expect(store.getState().selectedId).toBe('a'); expect(close).not.toHaveBeenCalled();
  expect(useWorkspaceModeStore.getState().mode).toBe('training');
});
it('waits for the closing document flush, prevents duplicate close and selects a neighbour', async () => {
  await store.getState().refresh(); await store.getState().request('a'); await store.getState().request('b');
  let finish!: (value: boolean) => void;
  const close = vi.fn(() => new Promise<boolean>(resolve => { finish = resolve; }));
  store.getState().registerDocument('b', { close });
  const pending = store.getState().closeDocument('b');
  expect(await store.getState().closeDocument('b')).toBe(false);
  expect(store.getState().documents).toHaveLength(2); expect(store.getState().selectedId).toBe('b');
  finish(true); expect(await pending).toBe(true);
  expect(store.getState().selectedId).toBe('a'); expect(close).toHaveBeenCalledOnce();
});
it('keeps the tab and current selection on failed durable save or blocked operation', async () => {
  await store.getState().refresh(); await store.getState().request('a');
  store.getState().registerDocument('a', { close: () => Promise.reject(new Error('保存失败')) });
  expect(await store.getState().closeDocument('a')).toBe(false);
  expect(store.getState().documents).toEqual([{ id: 'a', name: '甲' }]);
  expect(store.getState().error).toBe('保存失败'); expect(store.getState().selectedId).toBe('a');
  store.getState().registerDocument('a', { close: () => Promise.resolve(false) });
  expect(await store.getState().closeDocument('a')).toBe(false);
});
it('creates new projects from the browser without an editor owner and opens their document', async () => {
  await store.getState().refresh(); api.create.mockResolvedValue({ id: 'c', name: '丙' });
  await store.getState().request(); expect(store.getState().creating).toBe(true);
  await store.getState().createProject('丙');
  expect(store.getState().documents).toEqual([{ id: 'c', name: '丙' }]);
  expect(store.getState().selectedId).toBe('c'); expect(store.getState().creating).toBe(false);
});
it('only removes the active guard and closes training mode after the last tab closes', async () => {
  await store.getState().refresh(); await store.getState().request('a');
  const release = store.getState().registerDocument('a', { close: () => Promise.resolve(false) });
  store.getState().registerDocument('a', { close: () => Promise.resolve(true) }); release();
  expect(await store.getState().closeDocument('a')).toBe(true);
  expect(store.getState().documents).toEqual([]); expect(useWorkspaceModeStore.getState().mode).toBeNull();
});
