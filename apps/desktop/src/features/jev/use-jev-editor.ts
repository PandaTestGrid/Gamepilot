/**
 * Jev 积木编辑器的状态编排：加载 `jev.json`、增删改积木/连线、防抖自动保存。
 *
 * 和策略树一致：没有手动「保存」按钮，改动先改本地图，300ms 后编译成 `JevAutomation`
 * 写回 `jev.json`（串行队列，回包不会乱序覆盖新草稿）；运行前 flush 并校验。
 * 文档有硬问题时先不写盘（避免把半成品丢给引擎），但「还没放动作」这类只拦运行。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type {
  JevActionPatch,
  JevLoadState,
  JevQuestionPatch,
  JevStopPatch,
} from '@/features/jev/jev-editor-patches';
import { patchAction, patchQuestion, patchStop } from '@/features/jev/jev-editor-patches';
import { messageOf } from '@/lib/errors';
import {
  compileJevGraph,
  createJevBlock,
  parseJevAutomation,
  type JevBlock,
  type JevBlockPreset,
  type JevConnectionInput,
  type JevEdge,
  type JevGraph,
  type JevMeta,
} from '@/lib/jev/jev-compile';
import { jevGet, jevSave } from '@/lib/jev/jev-rpc';
import { match3Template, minimalTemplate } from '@/lib/jev/jev-template';
import { registerWorkflowSaveFlush } from '@/lib/workflow/workflow-save-flush';

export type { JevActionPatch, JevLoadState, JevQuestionPatch, JevStopPatch } from '@/features/jev/jev-editor-patches';

export interface JevEditor {
  readonly meta: JevMeta;
  readonly graph: JevGraph;
  readonly selectedId: string | null;
  readonly selectedBlock: JevBlock | null;
  readonly loadState: JevLoadState;
  readonly error: string | null;
  readonly dirty: boolean;
  readonly saveIssues: readonly string[];
  readonly runIssues: readonly string[];
  readonly select: (id: string | null) => void;
  readonly addBlock: (preset: JevBlockPreset) => string;
  /** 载入消消乐模板（两个选格子问题 + 从起点到终点的滑动），替换当前积木图 */
  readonly loadMatch3Template: (recognizers: readonly string[]) => void;
  /** 载入最小模板（一个「选元素」问题 + 点击答案），给空画布起手用 */
  readonly loadMinimalTemplate: (recognizers: readonly string[]) => void;
  readonly updateMeta: (patch: Partial<JevMeta>) => void;
  readonly updateQuestion: (id: string, patch: JevQuestionPatch) => void;
  readonly updateAction: (id: string, patch: JevActionPatch) => void;
  readonly updateStop: (id: string, patch: JevStopPatch) => void;
  readonly removeBlock: (id: string) => void;
  readonly removeEdge: (id: string) => void;
  readonly connect: (input: JevConnectionInput) => void;
  /** 运行前调用：等自动保存落地、校验可运行性；返回 false 时 error 已写原因 */
  readonly save: () => Promise<boolean>;
}

const AUTOSAVE_DELAY_MS = 300;

export function useJevEditor(workflowRoot = ''): JevEditor {
  const [meta, setMeta] = useState<JevMeta>(() => parseJevAutomation(null).meta);
  const [graph, setGraph] = useState<JevGraph>(() => parseJevAutomation(null).graph);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loadState, setLoadState] = useState<JevLoadState>('loading');
  const [error, setError] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);

  const savedSignature = useRef('');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 串行保存队列：连续编辑只按顺序写，回包不会乱序覆盖新草稿 */
  const chain = useRef<Promise<boolean>>(Promise.resolve(true));
  /** 卸载后不再 setState（切工作流时还会在卸载时 flush 一次） */
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const compiled = useMemo(() => compileJevGraph(graph, meta), [graph, meta]);
  const signature = JSON.stringify(compiled.automation);
  const selectedBlock = useMemo(
    () => graph.blocks.find((block) => block.id === selectedId) ?? null,
    [graph, selectedId],
  );

  const flush = useCallback((): Promise<boolean> => {
    const current = compileJevGraph(graph, meta);
    const target = JSON.stringify(current.automation);
    if (target === savedSignature.current) {
      return Promise.resolve(true);
    }
    if (current.issues.length > 0) {
      setError(current.issues[0] ?? null);
      return Promise.resolve(false);
    }
    const run = chain.current.then(async () => {
      if (target === savedSignature.current) {
        return true;
      }
      try {
        await jevSave(current.automation, workflowRoot);
        savedSignature.current = target;
        if (!alive.current) {
          return true;
        }
        setDirty(false);
        setError(null);
        return true;
      } catch (cause) {
        if (alive.current) {
          setError(messageOf(cause));
          setDirty(true);
        }
        return false;
      }
    });
    chain.current = run.catch(() => false);
    return run;
  }, [graph, meta, workflowRoot]);

  // 切工作流/切工作区前由 session/library 统一 flush；卸载时再兜底一次。
  // 用 ref 固定最新 flush，避免每次编辑（flush 身份变化）都触发一次"卸载保存"。
  const flushRef = useRef(flush);
  useEffect(() => {
    flushRef.current = flush;
  }, [flush]);
  useEffect(() => registerWorkflowSaveFlush(() => flushRef.current()), []);
  useEffect(
    () => () => {
      void flushRef.current();
    },
    [],
  );

  useEffect(() => {
    let cancelled = false;
    jevGet(workflowRoot)
      .then((result) => {
        if (cancelled) {
          return;
        }
        const parsed = parseJevAutomation(result.automation);
        const initial = compileJevGraph(parsed.graph, parsed.meta);
        savedSignature.current = JSON.stringify(initial.automation);
        setMeta(parsed.meta);
        setGraph(parsed.graph);
        setSelectedId(null);
        setDirty(false);
        setError(null);
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          setError(messageOf(cause));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadState('ready');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [workflowRoot]);

  // 改动 → 防抖自动落盘；只拦会写坏文档的硬问题，没放动作也照常保存
  useEffect(() => {
    if (loadState !== 'ready') {
      return;
    }
    if (signature === savedSignature.current) {
      return;
    }
    setDirty(true);
    if (compiled.issues.length > 0) {
      return;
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
  }, [signature, loadState, compiled.issues.length, flush]);

  const select = useCallback((id: string | null) => {
    setSelectedId(id);
  }, []);

  const addBlock = useCallback((preset: JevBlockPreset): string => {
    const block = createJevBlock(preset);
    setGraph((current) => ({ blocks: [...current.blocks, block], edges: current.edges }));
    setSelectedId(block.id);
    setError(null);
    return block.id;
  }, []);

  const loadMatch3Template = useCallback((recognizers: readonly string[]) => {
    const template = match3Template(recognizers);
    setMeta(template.meta);
    setGraph(template.graph);
    setSelectedId('ja_swap');
    setError(null);
  }, []);

  const loadMinimalTemplate = useCallback((recognizers: readonly string[]) => {
    const template = minimalTemplate(recognizers);
    setMeta(template.meta);
    setGraph(template.graph);
    setSelectedId('ja_tap');
    setError(null);
  }, []);

  const updateMeta = useCallback((patch: Partial<JevMeta>) => {
    setMeta((current) => ({ ...current, ...patch }));
    setError(null);
  }, []);

  const updateQuestion = useCallback((id: string, patch: JevQuestionPatch) => {
    setGraph((current) => ({
      ...current,
      blocks: current.blocks.map((block) => (block.id === id ? patchQuestion(block, patch) : block)),
    }));
    setError(null);
  }, []);

  const updateAction = useCallback((id: string, patch: JevActionPatch) => {
    setGraph((current) => ({
      ...current,
      blocks: current.blocks.map((block) => (block.id === id ? patchAction(block, patch) : block)),
    }));
    setError(null);
  }, []);

  const updateStop = useCallback((id: string, patch: JevStopPatch) => {
    setGraph((current) => ({
      ...current,
      blocks: current.blocks.map((block) => (block.id === id ? patchStop(block, patch) : block)),
    }));
    setError(null);
  }, []);

  const removeBlock = useCallback((id: string) => {
    setGraph((current) => {
      const removedEdges = current.edges.filter((edge) => edge.source === id || edge.target === id);
      const unbound = new Set(
        removedEdges
          .filter((edge) => edge.source === id)
          .map((edge) => `${edge.target}:${edge.targetHandle}`),
      );
      return {
        blocks: current.blocks.map((block) => {
          if (
            !unbound.has(`${block.id}:target`) &&
            !unbound.has(`${block.id}:direction`) &&
            !unbound.has(`${block.id}:from`) &&
            !unbound.has(`${block.id}:to`)
          ) {
            return block;
          }
          if (block.kind !== 'action') {
            return block;
          }
          return {
            ...block,
            ...(unbound.has(`${block.id}:target`) ? { targetKind: 'fixed-point' as const } : {}),
            ...(unbound.has(`${block.id}:direction`) ? { directionKind: 'fixed' as const } : {}),
            ...(unbound.has(`${block.id}:from`) ? { fromKind: 'center' as const } : {}),
            ...(unbound.has(`${block.id}:to`) ? { toKind: 'none' as const } : {}),
          };
        }).filter((block) => block.id !== id),
        edges: current.edges.filter((edge) => edge.source !== id && edge.target !== id),
      };
    });
    setSelectedId((current) => (current === id ? null : current));
    setError(null);
  }, []);

  const removeEdge = useCallback((id: string) => {
    setGraph((current) => {
      const removed = current.edges.find((edge) => edge.id === id);
      const blocks =
        removed &&
        (removed.targetHandle === 'target' ||
          removed.targetHandle === 'direction' ||
          removed.targetHandle === 'from' ||
          removed.targetHandle === 'to')
          ? current.blocks.map((block) => {
              if (block.id !== removed.target || block.kind !== 'action') {
                return block;
              }
              if (removed.targetHandle === 'target') {
                return { ...block, targetKind: 'fixed-point' as const };
              }
              if (removed.targetHandle === 'direction') {
                return { ...block, directionKind: 'fixed' as const };
              }
              if (removed.targetHandle === 'from') {
                return { ...block, fromKind: 'center' as const };
              }
              return { ...block, toKind: 'none' as const };
            })
          : current.blocks;
      return { blocks, edges: current.edges.filter((edge) => edge.id !== id) };
    });
    setError(null);
  }, []);

  const connect = useCallback((input: JevConnectionInput) => {
    setGraph((current) => {
      const source = current.blocks.find((block) => block.id === input.source);
      const target = current.blocks.find((block) => block.id === input.target);
      if (!source || source.kind !== 'question' || !target) {
        return current;
      }
      const validTarget =
        (input.targetHandle === 'stop' && target.kind === 'stop' && source.mode === 'noul') ||
        (input.targetHandle === 'stop'
          ? false
          : target.kind === 'action' &&
            source.mode === 'choice' &&
            ((input.targetHandle === 'target' && target.actionKind === 'tap') ||
              (input.targetHandle === 'direction' && target.actionKind === 'swipe') ||
              (input.targetHandle === 'from' && target.actionKind === 'swipe') ||
              (input.targetHandle === 'to' && target.actionKind === 'swipe')));
      if (!validTarget) {
        return current;
      }
      const edge: JevEdge = {
        id: `edge_${input.source}_${input.target}_${input.targetHandle}`,
        source: input.source,
        target: input.target,
        sourceHandle: 'answer',
        targetHandle: input.targetHandle,
      };
      const edges = current.edges.filter(
        (item) => !(item.target === input.target && item.targetHandle === input.targetHandle),
      );
      const blocks = current.blocks.map((block) => {
        if (block.id !== input.target || block.kind !== 'action') {
          return block;
        }
        if (input.targetHandle === 'target') {
          return { ...block, targetKind: 'answer' as const };
        }
        if (input.targetHandle === 'direction') {
          return { ...block, directionKind: 'answer' as const };
        }
        if (input.targetHandle === 'from') {
          return { ...block, fromKind: 'answer' as const };
        }
        if (input.targetHandle === 'to') {
          return { ...block, toKind: 'answer' as const };
        }
        return block;
      });
      return { blocks, edges: [...edges, edge] };
    });
    setError(null);
  }, []);

  const save = useCallback(async (): Promise<boolean> => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    const blockers = [...compiled.issues, ...compiled.runIssues];
    if (blockers.length > 0) {
      setError(blockers[0] ?? '积木配置不完整');
      return false;
    }
    await chain.current.catch(() => false);
    const ok = await flush();
    if (!ok) {
      return false;
    }
    setError(null);
    return true;
  }, [compiled.issues, compiled.runIssues, flush]);

  return {
    meta,
    graph,
    selectedId,
    selectedBlock,
    loadState,
    error,
    dirty,
    saveIssues: compiled.issues,
    runIssues: compiled.runIssues,
    select,
    addBlock,
    loadMatch3Template,
    loadMinimalTemplate,
    updateMeta,
    updateQuestion,
    updateAction,
    updateStop,
    removeBlock,
    removeEdge,
    connect,
    save,
  };
}
