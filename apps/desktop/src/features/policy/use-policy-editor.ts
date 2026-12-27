/**
 * 策略树编辑器的状态与动作编排（纯 React 状态，不引入新 store）。
 *
 * 真源是当前工作流目录下的 `policy.json`（`policy.get`）。**保存方式与工作流一致**：
 * 每次改动先乐观更新画布，然后自动落盘（防抖 + 串行队列），没有手动「保存」按钮；
 * 运行策略前会 flush 一次并做可运行性校验。
 *
 * 复制/粘贴用编辑器内剪贴板（不写系统剪贴板）；折叠状态按工作流记 localStorage。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { loadPolicyCollapsed, prunePolicyCollapsed, savePolicyCollapsed, togglePolicyCollapsed } from '@/lib/policy/policy-collapse';
import { copyPolicySubtree, pastePolicySubtree } from '@/lib/policy/policy-clipboard';
import { withRecordedRecognizer } from '@/lib/policy/policy-condition';
import { policyConfigIssues } from '@/lib/policy/policy-config';
import {
  clonePolicyParams,
  createDefaultPolicyRoot,
  createPolicyTemplate,
  DEFAULT_POLICY_ROOT_ID,
  defaultPolicyDoc,
  type PolicyTemplate,
  policyTypeMeta,
} from '@/lib/policy/policy-meta';
import {
  addPolicyNode,
  asPolicyRecord,
  findPolicyNode,
  migrateLegacyRoot,
  parsePolicyDoc,
  POLICY_CLICK_ACTION_TYPES,
  removePolicyNode,
  reorderPolicyChildren,
  wrapPolicyNode,
  reparentPolicyNode,
  serializePolicyDoc,
  sortPolicySiblings,
  updatePolicyNode,
  type PolicyNodePatch,
} from '@/lib/policy/policy-model';
import { policyGet, policySave } from '@/lib/policy/policy-rpc';
import { statusesFromEvents } from '@/lib/policy/policy-runtime';
import type { PolicyDoc, PolicyNode, PolicyStatusMap } from '@/lib/policy/types';
import { registerWorkflowSaveFlush } from '@/lib/workflow/workflow-save-flush';
import { useDeviceStore } from '@/stores/device.store';
import { useEventStore } from '@/stores/event.store';

export type PolicyLoadState = 'loading' | 'ready';

export interface PolicyEditor {
  readonly doc: PolicyDoc;
  readonly selectedId: string | null;
  readonly selectedNode: PolicyNode | null;
  readonly statusById: PolicyStatusMap;
  readonly loadState: PolicyLoadState;
  readonly error: string | null;
  /** 当前工作流类型（引擎返回；旧引擎为空串） */
  readonly workflowType: string;
  /** 还有没落盘的改动（界面不再显示"未保存"，运行前会 flush） */
  readonly dirty: boolean;
  /** 编辑器内剪贴板（复制的子树快照） */
  readonly clipboard: PolicyNode | null;
  /** 按工作流记住的折叠节点 */
  readonly collapsedIds: ReadonlySet<string>;
  readonly select: (id: string | null) => void;
  readonly addNode: (type: string) => void;
  readonly addChild: (type: string) => void;
  readonly applyTemplate: (template: PolicyTemplate) => void;
  readonly updateNode: (patch: PolicyNodePatch) => void;
  /** 按 id 改节点（画布卡片内直接配置，不要求先选中） */
  readonly updateNodeById: (id: string, patch: PolicyNodePatch) => void;
  readonly removeSelected: () => void;
  readonly reparentSelected: (parentId: string) => void;
  /** 把节点挂到指定父节点下（右键菜单/拖拽用） */
  readonly addChildNode: (parentId: string, type: string) => void;
  /** 按画布从左到右的位置重排同级（左边先执行） */
  readonly reorderChildren: (parentId: string, orderedIds: readonly string[]) => void;
  /** 空装饰节点拖到别的节点上：把目标包成子节点 */
  readonly wrapNode: (decoratorId: string, targetId: string) => void;
  /** 复制 / 粘贴整棵子树（id 为空时用当前选中节点/根） */
  readonly copyNode: (id: string | null) => void;
  readonly pasteInto: (parentId: string | null) => void;
  /** 删除指定节点（连带子树） */
  readonly removeNode: (id: string) => void;
  readonly reparentNode: (id: string, parentId: string) => void;
  /** 折叠/展开子树 */
  readonly toggleCollapsed: (id: string) => void;
  /** 参数恢复成该类型默认值 */
  readonly resetNodeParams: (id: string) => void;
  /** 界面内部错误（例如非法拖拽）直接写进错误条 */
  readonly reportError: (message: string) => void;
  /** 策略节点里录完识别器：回填到条件槽位或动作目标 */
  readonly applyRecordedRecognizer: (nodeId: string, slot: number, label: string) => void;
  /** 运行前调用：等自动保存落地、校验可运行性；返回 false 时 error 已写原因 */
  readonly save: () => Promise<boolean>;
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function signatureOf(doc: PolicyDoc): string {
  return JSON.stringify(serializePolicyDoc(doc));
}

const AUTOSAVE_DELAY_MS = 300;

export function usePolicyEditor(workflowRoot = ''): PolicyEditor {
  const [doc, setDoc] = useState<PolicyDoc>(defaultPolicyDoc);
  // 默认根节点先在画布上选中：读取完成前用户也能直接往根上加节点
  const [selectedId, setSelectedId] = useState<string | null>(DEFAULT_POLICY_ROOT_ID);
  /** 已完成加载的工作流目录：loadState 由它派生，切目录的当帧就失效（旧改动/旧回包不能写进新目录） */
  const [loadedRoot, setLoadedRoot] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [workflowType, setWorkflowType] = useState('');
  const loadState: PolicyLoadState = loadedRoot === workflowRoot ? 'ready' : 'loading';
  const [clipboard, setClipboard] = useState<PolicyNode | null>(null);
  const [collapsedState, setCollapsedState] = useState<ReadonlySet<string>>(() =>
    loadPolicyCollapsed(workflowRoot),
  );
  const activeId = useDeviceStore((state) => state.activeId);
  const events = useEventStore((state) => (activeId ? state.events[activeId] : undefined));

  const docRef = useRef(doc);
  const savedSignature = useRef(signatureOf(defaultPolicyDoc()));
  /** 已落盘签名的响应式镜像：dirty / saveBlocked 由它派生（不在 effect 里 setState） */
  const [savedSignatureKey, setSavedSignatureKey] = useState(() => signatureOf(defaultPolicyDoc()));
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 串行保存队列：连续编辑只按顺序写，回包不会乱序覆盖新编辑 */
  const chain = useRef<Promise<boolean>>(Promise.resolve(true));
  /** 卸载后不再 setState（切工作流时还会在卸载时 flush 一次） */
  const alive = useRef(true);

  useEffect(() => {
    docRef.current = doc;
  }, [doc]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  /** 当前 workflowRoot（保存回包据此判断是否已经切走） */
  const workflowRootRef = useRef(workflowRoot);
  const workflowTypeRef = useRef('');
  useEffect(() => {
    workflowRootRef.current = workflowRoot;
  }, [workflowRoot]);

  // 折叠状态按工作流恢复（面板按工作流重挂载）；文档里已不存在的 id 在读取时剪掉
  const collapsedIds = useMemo(
    () => (doc.root ? prunePolicyCollapsed(collapsedState, [doc.root]) : collapsedState),
    [collapsedState, doc.root],
  );

  const statusById = useMemo(() => statusesFromEvents(doc, events ?? []), [doc, events]);
  const selectedNode = useMemo(() => findPolicyNode(doc, selectedId), [doc, selectedId]);
  /** 有没落盘的改动（派生，不在 effect 里 setState） */
  const dirty = useMemo(
    () => loadState === 'ready' && signatureOf(doc) !== savedSignatureKey,
    [doc, loadState, savedSignatureKey],
  );

  const flush = useCallback((): Promise<boolean> => {
    const targetRoot = workflowRoot;
    const target = docRef.current;
    const targetSignature = signatureOf(target);
    const targetType = workflowTypeRef.current;
    if (targetType && targetType !== 'policy') {
      return Promise.resolve(true);
    }
    if (targetSignature === savedSignature.current) {
      return Promise.resolve(true);
    }
    const run = chain.current.then(async () => {
      if (targetType && targetType !== 'policy') {
        return true;
      }
      if (targetSignature === savedSignature.current) {
        return true;
      }
      try {
        const result = await policySave(serializePolicyDoc(target), targetRoot);
        // 保存回包到达时已经切到别的目录：写盘结果只属于旧目录，不能改当前目录的内存/签名
        if (workflowRootRef.current !== targetRoot) {
          return true;
        }
        savedSignature.current = targetSignature;
        if (alive.current) {
          setSavedSignatureKey(targetSignature);
        }
        if (!alive.current) {
          return true;
        }
        // 回包期间又有新编辑：保留内存里的新编辑，交给下一轮自动保存，不拿旧回包覆盖
        if (signatureOf(docRef.current) === targetSignature) {
          const saved = parsePolicyDoc(result.policy) ?? target;
          setDoc(sortPolicySiblings(saved));
          setSelectedId((current) =>
            current && findPolicyNode(saved, current) ? current : (saved.root?.id ?? null),
          );
        }
        return true;
      } catch (cause) {
        if (alive.current && workflowRootRef.current === targetRoot) {
          setError(messageOf(cause));
        }
        return false;
      }
    });
    chain.current = run.catch(() => false);
    return run;
  }, [workflowRoot]);

  // 切工作流/切工作区前由 session/library 统一 flush；卸载时再兜底一次。
  // 用 ref 固定最新 flush，避免每次编辑（flush 身份变化）都触发一次"卸载保存"。
  const flushRef = useRef(flush);
  useEffect(() => {
    flushRef.current = flush;
  }, [flush]);
  useEffect(() => registerWorkflowSaveFlush(() => flushRef.current()), []);
  useEffect(
    () => () => {
      // 卸载（切工作流/关面板）时尝试 flush；失败只报错（没有草稿兜底，和工作流一致）。
      void flushRef.current();
    },
    [workflowRoot],
  );

  useEffect(() => {
    let cancelled = false;
    workflowTypeRef.current = '';
    policyGet(workflowRoot)
      .then((result) => {
        if (cancelled || workflowRootRef.current !== workflowRoot) {
          return;
        }
        const loadedType = typeof result.workflowType === 'string' ? result.workflowType : '';
        workflowTypeRef.current = loadedType;
        setWorkflowType(loadedType);
        const parsed = parsePolicyDoc(result.policy);
        // 空策略也先摆好入口（Root → 空选择器），用户直接从顶层选择器往下挂节点
        const baseDoc: PolicyDoc = parsed
          ? parsed.root
            ? parsed
            : { ...parsed, root: createDefaultPolicyRoot() }
          : defaultPolicyDoc();
        // 旧文档（根不是 root）自动包一层透明 Root，并在下一次自动保存时落盘升级
        const baseMigration = migrateLegacyRoot(baseDoc);
        const sortedLoaded = sortPolicySiblings(baseMigration.doc);
        // 迁移时签名基准用旧形状，保证"打开即保存一次新 schema"
        savedSignature.current = signatureOf(
          baseMigration.migrated ? sortPolicySiblings(baseDoc) : sortedLoaded,
        );
        setSavedSignatureKey(savedSignature.current);
        const displayed = sortedLoaded;
        setDoc(displayed);
        // 默认选中顶层逻辑节点（Root 下面的选择器），左栏加节点直接生效
        setSelectedId(displayed.root?.children[0]?.id ?? displayed.root?.id ?? null);
        setError(null);
      })
      .catch((cause: unknown) => {
        if (!cancelled && workflowRootRef.current === workflowRoot) {
          // 文件坏了/引擎旧：照实显示；不要把它当成"没有策略"悄悄清空
          setError(messageOf(cause));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadedRoot(workflowRoot);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [workflowRoot]);

  // 改动 → 防抖自动落盘（与工作流一样的"边改边存"）
  useEffect(() => {
    if (loadState !== 'ready') {
      return;
    }
    if (signatureOf(doc) === savedSignature.current) {
      return;
    }
    // 结构/参数还没配完也照常实时落盘（引擎存储层收未配完的树；运行前才做可运行性校验）。
    if (timer.current) {
      clearTimeout(timer.current);
    }
    timer.current = setTimeout(() => {
      timer.current = null;
      void flush();
    }, AUTOSAVE_DELAY_MS);
    return () => {
      if (timer.current) {
        clearTimeout(timer.current);
        timer.current = null;
      }
    };
  }, [doc, loadState, flush]);

  const select = useCallback((id: string | null) => {
    setSelectedId(id);
  }, []);

  const addNode = useCallback(
    (type: string) => {
      const result = addPolicyNode(docRef.current, type, selectedId);
      if (!result.nodeId) {
        setError(result.error ?? '无法添加节点');
        return;
      }
      setDoc(sortPolicySiblings(result.doc));
      setSelectedId(result.nodeId);
      setError(null);
    },
    [selectedId],
  );

  const addChildNode = useCallback((parentId: string, type: string) => {
    const result = addPolicyNode(docRef.current, type, parentId);
    if (!result.nodeId) {
      setError(result.error ?? '无法添加节点');
      return;
    }
    setDoc(sortPolicySiblings(result.doc));
    setSelectedId(result.nodeId);
    setError(null);
  }, []);

  const addChild = useCallback(
    (type: string) => {
      if (!selectedId) {
        setError('先选择父节点');
        return;
      }
      addChildNode(selectedId, type);
    },
    [addChildNode, selectedId],
  );

  const applyTemplate = useCallback((template: PolicyTemplate) => {
    const next = createPolicyTemplate(template);
    setDoc(sortPolicySiblings(next));
    setSelectedId(next.root?.children[0]?.id ?? next.root?.id ?? null);
    setError(null);
  }, []);

  const updateNode = useCallback(
    (patch: PolicyNodePatch) => {
      if (!selectedId) {
        return;
      }
      setDoc((current) => sortPolicySiblings(updatePolicyNode(current, selectedId, patch)));
      setError(null);
    },
    [selectedId],
  );

  const updateNodeById = useCallback((id: string, patch: PolicyNodePatch) => {
    setDoc((current) => sortPolicySiblings(updatePolicyNode(current, id, patch)));
    setError(null);
  }, []);

  const removeNode = useCallback((id: string) => {
    // 根节点是整棵树的入口（和流程的启动器一样）：删了树就空了，只允许换类型/模板，不删根
    if (docRef.current.root?.id === id) {
      setError('根节点不能删除');
      return;
    }
    const next = removePolicyNode(docRef.current, id);
    setDoc(sortPolicySiblings(next));
    setSelectedId((current) => (current && findPolicyNode(next, current) ? current : (next.root?.id ?? null)));
    setError(null);
  }, []);

  const removeSelected = useCallback(() => {
    if (!selectedId) {
      return;
    }
    removeNode(selectedId);
  }, [removeNode, selectedId]);

  const wrapNode = useCallback((decoratorId: string, targetId: string) => {
    const result = wrapPolicyNode(docRef.current, decoratorId, targetId);
    if (result.error) {
      setError(result.error);
      return;
    }
    if (result.moved) {
      setDoc(sortPolicySiblings(result.doc));
      setSelectedId(decoratorId);
      setError(null);
    }
  }, []);

  const reorderChildren = useCallback((parentId: string, orderedIds: readonly string[]) => {
    const result = reorderPolicyChildren(docRef.current, parentId, orderedIds);
    if (result.error) {
      setError(result.error);
      return;
    }
    if (result.moved) {
      setDoc(sortPolicySiblings(result.doc));
      setError(null);
    }
  }, []);

  const reparentNode = useCallback((id: string, parentId: string) => {
    const result = reparentPolicyNode(docRef.current, id, parentId);
    if (result.error) {
      setError(result.error);
      return;
    }
    if (result.moved) {
      setDoc(sortPolicySiblings(result.doc));
      setError(null);
    }
  }, []);

  const reparentSelected = useCallback(
    (parentId: string) => {
      if (!selectedId) return;
      reparentNode(selectedId, parentId);
    },
    [reparentNode, selectedId],
  );

  const copyNode = useCallback((id: string | null) => {
    const target = id ?? selectedId;
    if (!target) {
      setError('先选择要复制的节点');
      return;
    }
    const result = copyPolicySubtree(docRef.current, target);
    if (!result.node) {
      setError(result.error ?? '复制失败');
      return;
    }
    setClipboard(result.node);
    setError(null);
  }, [selectedId]);

  const pasteInto = useCallback(
    (parentId: string | null) => {
      const target = parentId ?? selectedId;
      const result = pastePolicySubtree(docRef.current, clipboard, target);
      if (!result.pasted || !result.nodeId) {
        setError(result.error ?? '粘贴失败');
        return;
      }
      setDoc(sortPolicySiblings(result.doc));
      setSelectedId(result.nodeId);
      setError(null);
    },
    [clipboard, selectedId],
  );

  const toggleCollapsed = useCallback(
    (id: string) => {
      setCollapsedState((current) => {
        const next = togglePolicyCollapsed(current, id);
        savePolicyCollapsed(workflowRoot, next);
        return next;
      });
    },
    [workflowRoot],
  );

  const resetNodeParams = useCallback((id: string) => {
    const node = findPolicyNode(docRef.current, id);
    if (!node) {
      return;
    }
    const defaults = clonePolicyParams(policyTypeMeta(node.type).defaultParams);
    setDoc((current) => sortPolicySiblings(updatePolicyNode(current, id, { params: defaults })));
    setError(null);
  }, []);

  const reportError = useCallback((message: string) => {
    setError(message);
  }, []);

  const applyRecordedRecognizer = useCallback((nodeId: string, slot: number, label: string) => {
    setDoc((current) => {
      const node = findPolicyNode(current, nodeId);
      if (!node) {
        return current;
      }
      if (node.type === 'compare') {
        return updatePolicyNode(current, nodeId, {
          params: withRecordedRecognizer(node.params, slot, label),
          label: autoLabel(node, `识别到 ${label}`),
        });
      }
      if (node.type === 'skill') {
        const action = { ...(asPolicyRecord(node.params.action) ?? {}) };
        const existing = typeof action.type === 'string' ? action.type : '';
        // 录识别器只改变定位目标：点击家族保留原类型（双击/长按），其它动作退回点击
        action.type = (POLICY_CLICK_ACTION_TYPES as readonly string[]).includes(existing)
          ? existing
          : 'click';
        action.target = label;
        delete action.x;
        delete action.y;
        return updatePolicyNode(current, nodeId, {
          params: { ...node.params, action },
          label: autoLabel(node, `点击 ${label}`),
        });
      }
      return current;
    });
    setSelectedId(nodeId);
    setError(null);
  }, []);

  const save = useCallback(async (): Promise<boolean> => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    // 树还没搭完整（组合节点没子节点等）：前端先拦下，不把半成品丢给引擎换一条校验错误
    const preIssues = policyConfigIssues(docRef.current);
    if (preIssues.length > 0) {
      setError(preIssues[0] ?? '策略树校验失败');
      return false;
    }
    // 先等在途保存落地，再检查是否还有更新后的编辑
    await chain.current.catch(() => false);
    if (signatureOf(docRef.current) === savedSignature.current) {
      const issues = policyConfigIssues(docRef.current);
      if (issues.length > 0) {
        setError(issues[0] ?? '策略树校验失败');
        return false;
      }
      setError(null);
      return true;
    }
    const ok = await flush();
    if (!ok) {
      return false;
    }
    const issues = policyConfigIssues(docRef.current);
    if (issues.length > 0) {
      setError(issues[0] ?? '策略树校验失败');
      return false;
    }
    setError(null);
    return true;
  }, [flush]);

  return {
    doc,
    selectedId,
    selectedNode,
    statusById,
    loadState,
    error,
    workflowType,
    dirty,
    clipboard,
    collapsedIds,
    select,
    addNode,
    addChild,
    applyTemplate,
    updateNode,
    updateNodeById,
    removeSelected,
    reorderChildren,
    wrapNode,
    reparentSelected,
    addChildNode,
    copyNode,
    pasteInto,
    removeNode,
    reparentNode,
    toggleCollapsed,
    resetNodeParams,
    reportError,
    applyRecordedRecognizer,
    save,
  };
}

/** 节点还是默认名时，用录到的识别器给一个人话名字；用户改过就不覆盖。 */
function autoLabel(node: PolicyNode, next: string): string {
  const defaultLabel = policyTypeMeta(node.type).defaultLabel;
  return !node.label.trim() || node.label.trim() === defaultLabel ? next : node.label;
}
