/**
 * 中间栏的工作流标签与开始页历史：打开/关闭/改名/修剪标签，左右分屏开关。
 *
 * 与 store 解耦：由 ui.store 以 \createWorkflowTabsActions(set, get)\ 组装。
 */
import { workflowRootKey } from '@/lib/workflow/workflow-root';
import { useGraphStore } from '@/stores/graph.store';

import { reportSessionError } from '@/stores/session/access';

import { currentWorkflowRoot } from './context';
import { saveOpenWorkflowTabs, saveWorkflowHistory, withVisit } from './prefs';
import type { UIGet, UISet, UiState } from './types';

export function createWorkflowTabsActions(
  set: UISet,
  get: UIGet,
): Pick<
  UiState,
  | 'toggleWorkflowSplit'
  | 'pruneOpenWorkflowTabs'
  | 'clearOpenWorkflowTabs'
  | 'hideStartPage'
  | 'renameOpenWorkflowTab'
  | 'openWorkflowTab'
  | 'clearWorkflowHistory'
  | 'closeWorkflowTab'
  | 'reorderWorkflowTabs'
> {
  return {
  toggleWorkflowSplit: () => {
    const current = currentWorkflowRoot();
    const state = get();
    if (state.workflowSplitOpen) {
      set({ workflowSplitOpen: false });
      return;
    }
    const peer = state.openWorkflowTabs.find((root) => root && root !== current);
    if (!peer) {
      reportSessionError('再打开一个工作流标签才能左右分屏');
      return;
    }
    useGraphStore.getState().cacheActiveWorkflowSnapshot();
    set({ workflowSplitOpen: true });
  },

  pruneOpenWorkflowTabs: (keepRoots) => {
    set((state) => {
      const keep = new Set(keepRoots.filter(Boolean).map(workflowRootKey));
      if (keep.size === 0) {
        return {};
      }
      // 只保留「仍在工作区树里」的工作流标签；不能按工作区根前缀保留，
      // 否则删了 hello 后标签还在，点一下 project.set 又会把目录建回来。
      const kept = state.openWorkflowTabs.filter((root) => keep.has(workflowRootKey(root)));
      if (kept.length === state.openWorkflowTabs.length) {
        return {};
      }
      saveOpenWorkflowTabs(kept);
      return { openWorkflowTabs: kept };
    });
  },
  clearOpenWorkflowTabs: () =>
    set((state) => {
      if (state.openWorkflowTabs.length === 0) {
        return { startPageOpen: true };
      }
      saveOpenWorkflowTabs([]);
      return { openWorkflowTabs: [], workflowSplitOpen: false, startPageOpen: true };
    }),
  hideStartPage: () => set({ startPageOpen: false }),
  renameOpenWorkflowTab: (fromRoot, toRoot) =>
    set((state) => {
      if (!fromRoot || !toRoot) {
        return state;
      }
      const fromKey = workflowRootKey(fromRoot);
      const toKey = workflowRootKey(toRoot);
      if (!state.openWorkflowTabs.some((item) => workflowRootKey(item) === fromKey)) {
        return state;
      }
      const seen = new Set<string>();
      const openWorkflowTabs: string[] = [];
      for (const item of state.openWorkflowTabs) {
        const mapped = workflowRootKey(item) === fromKey ? toRoot : item;
        const key = workflowRootKey(mapped);
        if (!seen.has(key)) {
          seen.add(key);
          openWorkflowTabs.push(mapped);
        }
      }
      saveOpenWorkflowTabs(openWorkflowTabs);
      return { openWorkflowTabs: toKey ? openWorkflowTabs : state.openWorkflowTabs };
    }),

  openWorkflowTab: (root) =>
    set((state) => {
      if (!root) {
        return state;
      }
      const workflowHistory = withVisit(state.workflowHistory, root, Date.now());
      saveWorkflowHistory(workflowHistory);
      if (state.openWorkflowTabs.includes(root)) {
        // 标签已经开着：仍然要更新「历史」的最近访问时间，并收起开始页
        return { workflowHistory, startPageOpen: false };
      }
      const openWorkflowTabs = [...state.openWorkflowTabs, root];
      saveOpenWorkflowTabs(openWorkflowTabs);
      return { openWorkflowTabs, workflowHistory, startPageOpen: false };
    }),
  clearWorkflowHistory: () => {
    saveWorkflowHistory([]);
    set({ workflowHistory: [] });
  },
  closeWorkflowTab: (root) =>
    set((state) => {
      const key = workflowRootKey(root);
      if (!state.openWorkflowTabs.some((item) => workflowRootKey(item) === key)) {
        return state;
      }
      const openWorkflowTabs = state.openWorkflowTabs.filter((item) => workflowRootKey(item) !== key);
      saveOpenWorkflowTabs(openWorkflowTabs);
      const workflowSplitOpen =
        state.workflowSplitOpen &&
        openWorkflowTabs.length >= 2 &&
        openWorkflowTabs.some((item) => item !== currentWorkflowRoot());
      return { openWorkflowTabs, workflowSplitOpen };
    }),

  reorderWorkflowTabs: (fromRoot, toRoot) =>
    set((state) => {
      const fromKey = workflowRootKey(fromRoot);
      const toKey = workflowRootKey(toRoot);
      const fromIndex = state.openWorkflowTabs.findIndex((item) => workflowRootKey(item) === fromKey);
      const toIndex = state.openWorkflowTabs.findIndex((item) => workflowRootKey(item) === toKey);
      if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) {
        return state;
      }
      const openWorkflowTabs = [...state.openWorkflowTabs];
      const [moved] = openWorkflowTabs.splice(fromIndex, 1);
      if (moved === undefined) {
        return state;
      }
      openWorkflowTabs.splice(toIndex, 0, moved);
      saveOpenWorkflowTabs(openWorkflowTabs);
      return { openWorkflowTabs };
    }),

  };
}
