/**
 * WorkspacePanel 的状态与动作（从 WorkspacePanel.tsx 拆出）。
 *
 * 只搬代码不改行为：添加/切换/重命名/删除工作区、⌘O/⌘F/Esc、拖拽导入、搜索过滤、
 * 折叠状态与"当前工作区"同步都在这里；JSX 由 `workspace/` 下的子组件消费本 hook 的返回值。
 */
import { type Dispatch, type SetStateAction, type RefObject, useCallback, useEffect, useState } from 'react';

import { useWorkspaceDrop } from '@/features/library/use-workspace-drop';
import { pickDirectoryResult } from '@/lib/window/native-dialog';
import { devLog } from '@/lib/rpc';
import type { WorkflowSummary, WorkspaceSummary } from '@/lib/rpc';
import type { WorkflowType } from '@/lib/workflow/workflow-type';
import { baseName, isAbsolutePath, searchWorkflows, searchWorkspaces } from '@/lib/workflow/workspace-tree';
import { useEngineStore } from '@/stores/engine.store';
import { useLibraryStore } from '@/stores/library.store';
import { useSessionStore } from '@/stores/session.store';
import type { AddStep } from '@/features/library/workspace/constants';

export interface WorkspacePanelModel {
  /** 工作区列表（引擎唯一真源） */
  readonly workspaces: readonly WorkspaceSummary[];
  /** 当前工作区里的工作流 */
  readonly workflows: readonly WorkflowSummary[];
  readonly busy: boolean;
  /** 有文件夹正拖在侧栏上方（松手即添加） */
  readonly dropping: boolean;
  readonly query: string;
  readonly searchOpen: boolean;
  readonly settingsOpen: boolean;
  readonly addStep: AddStep;
  /** 手输兜底的目录（'' = 还没输） */
  readonly dir: string;
  readonly dirProblem: string;
  /** 正在起名字的那个工作区 root（'' = 没在起名） */
  readonly sessionIn: string;
  /** 正在改显示名的那个工作区 root（'' = 没在改名） */
  readonly renamingWs: string;
  /** 行内二次确认：'' | 'delete:<root>' | 'unlist:<root>' */
  readonly confirming: string;
  /** 收起的工作区（每个工作区各自独立；默认全展开） */
  readonly collapsed: ReadonlySet<string>;
  readonly current: string;
  readonly currentName: string;
  readonly rows: readonly WorkspaceSummary[];
  /** 某个工作区（展开时）要显示的工作流（已按搜索词过滤）。 */
  readonly workflowsFor: (root: string) => readonly WorkflowSummary[];
  /** 有工作区、但一个工作流都没有 */
  readonly emptyRegion: boolean;

  readonly setQuery: Dispatch<SetStateAction<string>>;
  readonly setSearchOpen: Dispatch<SetStateAction<boolean>>;
  readonly setSettingsOpen: Dispatch<SetStateAction<boolean>>;
  readonly setAddStep: Dispatch<SetStateAction<AddStep>>;
  readonly setDir: Dispatch<SetStateAction<string>>;
  readonly setConfirming: Dispatch<SetStateAction<string>>;
  readonly setSessionIn: Dispatch<SetStateAction<string>>;
  readonly setRenamingWs: Dispatch<SetStateAction<string>>;
  readonly setCollapsed: Dispatch<SetStateAction<ReadonlySet<string>>>;

  /** 登记一个目录（挑中的文件夹直接加；幂等） */
  readonly addDirectory: (picked: string) => Promise<boolean>;
  /** 开始"添加工作区"：先试系统文件夹选择器 */
  readonly beginAdd: () => void;
  readonly beginSession: (root: string, workspaceName: string, isCurrent: boolean) => Promise<void>;
  readonly submitSession: (name: string, description?: string, type?: WorkflowType) => void;
  readonly remove: (target: string, deleteFiles: boolean) => Promise<void>;
  readonly toggle: (root: string) => void;
  readonly openWorkspace: (root: string, workspaceName: string, isCurrent: boolean) => void;
  /** 点某个工作区里的工作流：不在当前工作区就先切过去，再打开它。 */
  readonly openWorkflow: (parentRoot: string, workflowRoot: string) => Promise<void>;
  /** 动别的工作区里的工作流前，先把那个工作区切过来（失败返回 false）。 */
  readonly ensureCurrentWorkspace: (root: string) => Promise<boolean>;
  /** 重新扫描磁盘上的工作区与工作流 */
  readonly refreshAll: () => void;
  /** 改工作区显示名（`workspace.add` 幂等） */
  readonly renameWorkspace: (root: string, name: string) => void;
}

export function useWorkspacePanel(dropTarget: RefObject<HTMLDivElement | null>): WorkspacePanelModel {
  const workspaces = useLibraryStore((state) => state.workspaces);
  const workflows = useLibraryStore((state) => state.workflows);
  const workflowLists = useLibraryStore((state) => state.workflowLists);
  const workspaceRoot = useLibraryStore((state) => state.workspaceRoot);
  const switchWorkflow = useSessionStore((state) => state.switchWorkflow);

  const addWorkspace = useLibraryStore((state) => state.addWorkspace);
  const removeWorkspace = useLibraryStore((state) => state.removeWorkspace);
  const refreshWorkspaces = useLibraryStore((state) => state.refreshWorkspaces);
  const createWorkflow = useLibraryStore((state) => state.createWorkflow);

  const [query, setQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [addStep, setAddStep] = useState<AddStep>('closed');
  const [dir, setDir] = useState('');
  const [busy, setBusy] = useState(false);
  /** 有文件夹正拖在侧栏上方（松手即添加），用来给个明确的落点提示 */
  const [dropping, setDropping] = useState(false);
  /** 正在起名字的那个工作区（'' = 没在起名）；＋ 之后弹表单，提交才 `workflow.create` */
  const [sessionIn, setSessionIn] = useState('');
  /** 正在改显示名的那个工作区 root（'' = 没在改名） */
  const [renamingWs, setRenamingWs] = useState('');
  /** 行内二次确认：'' | 'delete:<root>' | 'unlist:<root>' */
  const [confirming, setConfirming] = useState('');
  /**
   * 收起的工作区（**每个工作区各自独立**：展开 A 不会把 B 收起来；默认全展开）。
   * 只有点箭头才改，切工作区不动别人的状态。
   */
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());

  const dirProblem = dir.trim() === '' || isAbsolutePath(dir) ? '' : '要绝对路径（或 ~ 开头）';

  /**
   * 添加工作区：**一步到位** —— 挑中的文件夹直接登记，显示名默认取文件夹名（之后可改）。
   *
   * 同一个目录再加一次是幂等的（引擎语义）：所以"点名字切工作区""拖进来""⌘O 又选一遍"
   * 这些路径可以放心复用这一个动作。
   */
  const addDirectory = useCallback(
    async (picked: string): Promise<boolean> => {
      const trimmed = picked.trim();
      if (!trimmed) {
        return false;
      }
      setBusy(true);
      const ok = await addWorkspace(trimmed);
      setBusy(false);
      if (ok) {
        setAddStep('closed');
        setDir('');
      }
      return ok;
    },
    [addWorkspace],
  );

  /** 一次加多个（拖一堆文件夹进来）：逐个登记，最后一个成为当前 */
  const addDirectories = useCallback(
    async (paths: readonly string[]): Promise<void> => {
      const folders = paths.map((item) => item.trim()).filter(Boolean);
      if (folders.length === 0) {
        return;
      }
      setBusy(true);
      for (const folder of folders) {
        await addWorkspace(folder);
      }
      setBusy(false);
    },
    [addWorkspace],
  );

  /**
   * 开始"添加工作区"：先试**系统文件夹选择器**，选中就直接加。
   * 无原生对话框时退回手输路径并写日志。
   */
  const beginAdd = useCallback((): void => {
    setConfirming('');
    setSettingsOpen(false);
    setAddStep('pick');
    setDir('');
    void pickDirectoryResult().then((picked) => {
      if (picked.kind === 'picked') {
        void addDirectory(picked.path);
        setAddStep('closed');
        return;
      }
      if (picked.kind === 'cancelled') {
        // 用户自己点了取消：收起表单，不要弹一句"选择器不可用"
        setAddStep('closed');
        devLog('系统文件夹选择器：用户取消');
        return;
      }
      // 真的拿不到选择器：保留手输路径的表单（契约 v4 的兜底）
      devLog(`系统文件夹选择器不可用（${picked.reason}）：改成手输目录路径（拖文件夹进来也行）`);
    });
  }, [addDirectory]);

  /**
   * 工作区行尾的 ＋ = 在这个工作区里新建工作流：**先弹输入框让你起名**，提交了才建。
   *
   * 为什么不是"点一下直接建"：名字是你自己认这张图的方式（用户明确要"点完让我输名字"）。
   */
  const beginSession = useCallback(
    async (root: string, workspaceName: string, isCurrent: boolean): Promise<void> => {
      // 不是当前工作区就先切过去（幂等），否则新工作流会建到别的目录里
      // （先拿返回值再弹表单：切失败时表单会挂在一个切不过去的目录上）
      if (!isCurrent) {
        setBusy(true);
        const ok = await addWorkspace(root, workspaceName);
        setBusy(false);
        if (!ok) {
          return;
        }
      }
      setSessionIn(root);
    },
    [addWorkspace],
  );

  /** 表单提交（两个入口共用）：建完收起表单 */
  const submitSession = useCallback(
    (name: string, description?: string, type?: WorkflowType): void => {
      setSessionIn('');
      void createWorkflow(name, description, type);
    },
    [createWorkflow],
  );

  // 从 Finder 拖文件夹进来 = 添加工作区（webview 事件给的是真实路径）
  useWorkspaceDrop(dropTarget, {
    onEnter: () => setDropping(true),
    onLeave: () => setDropping(false),
    onDrop: (paths) => {
      setDropping(false);
      void addDirectories(paths);
    },
  });
  /** 移除工作区：deleteFiles=true → **真删除**（连目录里的工作流）；false → 只从列表移除 */
  const remove = useCallback(
    async (target: string, deleteFiles: boolean): Promise<void> => {
      setBusy(true);
      setConfirming('');
      await removeWorkspace(target, deleteFiles);
      setBusy(false);
    },
    [removeWorkspace],
  );

  // ⌘O = 添加工作区（面板没打开也能按），⌘F = 打开并聚焦搜索
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (!(event.metaKey || event.ctrlKey)) {
        return;
      }
      const key = event.key.toLowerCase();
      if (key === 'o') {
        event.preventDefault();
        beginAdd();
      } else if (key === 'f') {
        event.preventDefault();
        setSearchOpen(true);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [beginAdd]);

  // 引擎就绪后拉一次列表（别让用户自己点刷新；引擎没起来时拉会留下「引擎未启动」的假错误）
  const engineStatus = useEngineStore((state) => state.status);
  useEffect(() => {
    if (engineStatus !== 'ready') {
      return;
    }
    void refreshWorkspaces();
  }, [engineStatus, refreshWorkspaces]);

  /** 展开/收起一个工作区（点箭头，或点"已经在当前工作区"的名字）。 */
  const toggle = useCallback((root: string): void => {
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (next.has(root)) {
        next.delete(root);
      } else {
        next.add(root);
      }
      return next;
    });
  }, []);

  /**
   * 点工作区名字 = **切到这个工作区**（`workspace.add` 幂等）；
   * 已经在这个工作区里了 → 当成展开/收起（树的手感，和 IDE 一样）。
   * 切过去时只把目标行展开，**不动其它行的展开状态**。
   */
  const openWorkspace = useCallback(
    (root: string, workspaceName: string, isCurrent: boolean): void => {
      if (isCurrent) {
        toggle(root);
        return;
      }
      setCollapsed((previous) => {
        if (!previous.has(root)) {
          return previous;
        }
        const next = new Set(previous);
        next.delete(root);
        return next;
      });
      void addWorkspace(root, workspaceName);
    },
    [addWorkspace, toggle],
  );

  // Esc = 收起正在进行的行内表单（区域常驻，不"关面板"）
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setAddStep('closed');
        setConfirming('');
        setSessionIn('');
        setRenamingWs('');
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const visibleWorkspaces = searchWorkspaces(workspaces, query);
  const currentWorkspace = workspaces.find((item) => item.active || item.root === workspaceRoot);
  const current = currentWorkspace?.root ?? workspaceRoot;
  const currentName = currentWorkspace?.name ?? '';
  /** 某个工作区要显示的工作流：优先用缓存（多工作区同时展开），当前工作区兜底用 `workflows`。 */
  const workflowsFor = useCallback(
    (root: string): readonly WorkflowSummary[] =>
      searchWorkflows(workflowLists[root] ?? (root === workspaceRoot ? workflows : []), query),
    [query, workflowLists, workspaceRoot, workflows],
  );
  /** 打开别的工作区里的工作流：先切工作区，再切工作流。 */
  const openWorkflow = async (parentRoot: string, workflowRoot: string): Promise<void> => {
    if (parentRoot !== current) {
      setBusy(true);
      const ok = await addWorkspace(parentRoot);
      setBusy(false);
      if (!ok) {
        return;
      }
    }
    await switchWorkflow(workflowRoot);
  };
  /** 在别的工作区里改/删/复制工作流之前：先切过去（RPC 以当前工作区为准）。 */
  const ensureCurrentWorkspace = async (root: string): Promise<boolean> => {
    if (root === current) {
      return true;
    }
    setBusy(true);
    const ok = await addWorkspace(root);
    setBusy(false);
    return ok;
  };
  /**
   * 工作流行挂在"当前工作区行"下面，而那一行来自 `workspace.list`。
   * `workspace.list` 挂了但 `workspace.tree` 好着的时候（老引擎/临时错误），
   * 用 `workspace.tree` 的 root 兜一行出来，别让工作流凭空消失。
   */
  const listFailedButTreeOk = !currentWorkspace && current.length > 0;
  const fallbackRow: WorkspaceSummary | null = listFailedButTreeOk
    ? { name: baseName(current), root: current, active: true, exists: true }
    : null;
  /**
   * 搜索词命中了工作流、但没命中工作区名字时，把"当前工作区"这一行也带上 ——
   * 否则匹配到的工作流没有行可以挂（搜「斗技」应该能看到它）。
   */
  const rows =
    fallbackRow !== null
      ? [fallbackRow, ...visibleWorkspaces]
      : currentWorkspace && workflowsFor(current).length > 0 && !visibleWorkspaces.includes(currentWorkspace)
        ? [currentWorkspace, ...visibleWorkspaces]
        : visibleWorkspaces;
  /**
   * 「有工作区、但一个工作流都没有」时给一条明确的出路（契约 §3.3）：
   * 加了工作区却空着，用户得知道下一步是「＋ 工作流」（不是对着空列表发呆）。
   */
  const emptyRegion = rows.length > 0 && workflows.length === 0 && current.length > 0;

  const refreshAll = useCallback((): void => {
    void refreshWorkspaces();
    void useLibraryStore.getState().refresh();
  }, [refreshWorkspaces]);

  const renameWorkspace = useCallback(
    (root: string, name: string): void => {
      void addWorkspace(root, name);
    },
    [addWorkspace],
  );

  return {
    workspaces,
    workflows,
    busy,
    dropping,
    query,
    searchOpen,
    settingsOpen,
    addStep,
    dir,
    dirProblem,
    sessionIn,
    renamingWs,
    confirming,
    collapsed,
    current,
    currentName,
    rows,
    workflowsFor,
    emptyRegion,
    setQuery,
    setSearchOpen,
    setSettingsOpen,
    setAddStep,
    setDir,
    setConfirming,
    setSessionIn,
    setRenamingWs,
    setCollapsed,
    addDirectory,
    beginAdd,
    beginSession,
    submitSession,
    remove,
    toggle,
    openWorkspace,
    openWorkflow,
    ensureCurrentWorkspace,
    refreshAll,
    renameWorkspace,
  };
}
