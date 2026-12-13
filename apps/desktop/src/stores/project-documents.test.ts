import { beforeEach, expect, it, vi } from 'vitest';
import { useTargetFollowProjectStore as store } from './target-follow-project.store';
import { useWorkspaceModeStore as workspace } from './workspace-mode.store';
const rpc = vi.hoisted(() => ({ list: vi.fn() }));
vi.mock('@/lib/rpc/nav-project', () => ({ listNavProjects: rpc.list }));

beforeEach(() => { store.setState(store.getInitialState()); workspace.setState({ mode: null }); vi.clearAllMocks(); });
it('opens named projects independently and reveals existing documents without a save dependency', async () => {
  await store.getState().requestProject('a', '甲');
  const close = vi.fn().mockResolvedValue(false);
  store.getState().registerDocument('a', { close });
  await store.getState().requestProject('b', '乙');
  await store.getState().requestProject('a', '甲');
  expect(store.getState().documents).toEqual([{ id: 'a', name: '甲' }, { id: 'b', name: '乙' }]);
  expect(store.getState().projectId).toBe('a'); expect(close).not.toHaveBeenCalled();
  expect(workspace.getState().mode).toBe('target-follow');
});
it('waits for per-document save and selects neighbour only after acknowledgement', async () => {
  await store.getState().requestProject('a'); await store.getState().requestProject('b');
  let finish!: (value: boolean) => void;
  store.getState().registerDocument('b', { close: () => new Promise(resolve => { finish = resolve; }) });
  const closing = store.getState().closeDocument('b');
  expect(await store.getState().closeDocument('b')).toBe(false);
  expect(store.getState().documents).toHaveLength(2);
  finish(true); expect(await closing).toBe(true);
  expect(store.getState().projectId).toBe('a');
});
it('does not lose documents on blocked operations or failed saves', async () => {
  await store.getState().requestProject('a');
  store.getState().registerDocument('a', { close: () => Promise.resolve(false) });
  expect(await store.getState().closeDocument('a')).toBe(false);
  store.getState().registerDocument('a', { close: () => Promise.reject(new Error('保存失败')) });
  expect(await store.getState().closeDocument('a')).toBe(false);
  expect(store.getState().documents).toHaveLength(1); expect(store.getState().error).toBe('保存失败');
});
it('closing the last document leaves the workspace', async () => {
  await store.getState().requestProject('a');
  await store.getState().closeDocument('a');
  expect(workspace.getState().mode).toBeNull();
});
it('opens default project metadata on entry but cannot steal focus after leaving', async () => {
  rpc.list.mockResolvedValue({ projects: [{ id: 'default', name: '默认项目' }] });
  workspace.getState().open('target-follow'); await store.getState().ensureDocument();
  expect(rpc.list).toHaveBeenCalledWith('target-follow');
  expect(store.getState().documents).toEqual([{ id: 'default', name: '默认项目' }]);
  await store.getState().closeDocument('default');
  await store.getState().ensureDocument(); expect(store.getState().documents).toEqual([]);
});
