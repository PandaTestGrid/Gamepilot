/**
 * 画布状态与同步（从 FlowCanvas.tsx 拆出）：React Flow 的受控 nodes/edges、落盘坐标合并、
 * 选中态双向同步、撤销/重做快捷键、拖拽落盘、选中连线高亮。
 *
 * 行为与原内联逻辑逐行一致；受控约定见 CONVENTIONS §12.6-8（必须自己接 onNodesChange，
 * 拖动坐标记本地、落盘只在 onNodeDragStop）。
 */
import {
  applyEdgeChanges,
  applyNodeChanges,
  useEdgesState,
  useNodesState,
  type Edge,
  type EdgeChange,
  type NodeChange,
  type OnNodeDrag,
  type OnSelectionChangeFunc,
  type ReactFlowInstance,
} from '@xyflow/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { MenuAnchor } from '@/features/graph/GraphContextMenu';
import { selectionKey, stepsSignature } from '@/features/graph/flow/canvas/flow-canvas-utils';
import { mergeDerivedFlowNodes } from '@/features/graph/flow/flow-canvas-sync';
import { lastFailedStepId } from '@/features/graph/flow/flow-console';
import { flowHistoryHotkey } from '@/lib/flow/flow-history';
import { stepsToFlowCanvas, type FlowStepNodeType } from '@/lib/flow/flow-layout';
import type { FlowModulePointerDragContextValue } from '@/features/graph/flow/flow-module-pointer-drag';
import { flowHeadStepId, flowStepTitle } from '@/lib/flow/flow-step-meta';
import {
  useFlowModuleDropRegistration,
  useFlowNoticeAutoDismiss,
} from '@/features/graph/flow/use-flow-editor';
import { loadStoredPositions, storeStepPositions } from '@/lib/flow/node-positions';
import { useCurrentWorkflowLive, useCurrentWorkflowRunning } from '@/lib/hooks/useLiveWorkflow';
import { activeDevice, useDeviceStore } from '@/stores/device.store';
import { useEventStore } from '@/stores/event.store';
import { useGraphStore } from '@/stores/graph.store';
import { useUiStore } from '@/stores/ui.store';
import type { GraphData } from '@/types';

export function useFlowCanvasState({
  graph,
  readOnly = false,
  allowManualConnect = true,
  moduleDrag,
}: {
  graph: GraphData | undefined;
  readOnly?: boolean;
  /** 为 false 时禁止拖线改顺序（只读预览） */
  allowManualConnect?: boolean;
  moduleDrag: FlowModulePointerDragContextValue | null;
}) {
  const steps = useMemo(() => graph?.flow?.steps ?? [], [graph?.flow?.steps]);
  const sig = useMemo(() => stepsSignature(steps), [steps]);
  const devices = useDeviceStore((state) => state.devices);
  const activeId = useDeviceStore((state) => state.activeId);
  const deviceKind = activeDevice(devices, activeId)?.kind;
  const selectedNodeId = useGraphStore((state) => state.selectedNodeId);
  const selectedNodeIds = useGraphStore((state) => state.selectedNodeIds);
  const focusNodeRequest = useGraphStore((state) => state.focusNodeRequest);
  const selectNode = useGraphStore((state) => state.selectNode);
  const setNodeSelection = useGraphStore((state) => state.setNodeSelection);
  const connectFlowSteps = useGraphStore((state) => state.connectFlowSteps);
  const disconnectFlowEdge = useGraphStore((state) => state.disconnectFlowEdge);
  const appendFlowModule = useGraphStore((state) => state.appendFlowModule);
  const insertFlowModuleAfter = useGraphStore((state) => state.insertFlowModuleAfter);
  const insertFlowModuleBefore = useGraphStore((state) => state.insertFlowModuleBefore);
  const flowNotice = useGraphStore((state) => state.flowNotice);
  const clearFlowNotice = useGraphStore((state) => state.clearFlowNotice);
  const reportFlowNotice = useGraphStore((state) => state.reportFlowNotice);
  const removeFlowSteps = useGraphStore((state) => state.removeFlowSteps);
  const removeFlowStepKeepingGap = useGraphStore((state) => state.removeFlowStepKeepingGap);
  const undoFlow = useGraphStore((state) => state.undoFlow);
  const redoFlow = useGraphStore((state) => state.redoFlow);
  const wrapFlowSelectionInLoop = useGraphStore((state) => state.wrapFlowSelectionInLoop);
  const runningStepId = useGraphStore((state) => state.liveByDevice[activeId]?.node ?? null);
  const activeStepIds = useGraphStore((state) => state.liveByDevice[activeId]?.activeStepIds);
  const runningStepIds = useMemo(
    () => new Set(activeStepIds ?? (runningStepId ? [runningStepId] : [])),
    [activeStepIds, runningStepId],
  );
  const sessionRunning = useCurrentWorkflowRunning();
  const live = useCurrentWorkflowLive();
  const lockEdits = readOnly || live;
  // 画布只需要最后失败节点，不订阅整份高频事件列表。
  // 运行中失败高亮被隐藏，普通步骤日志不能唤起 ReactFlow 重渲染。
  const failedStepId = useEventStore((state) =>
    sessionRunning || !state.events[activeId] ? null : lastFailedStepId(state.events[activeId]),
  );
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const [moduleDragOver, setModuleDragOver] = useState(false);
  const [menu, setMenu] = useState<MenuAnchor | null>(null);
  const rfRef = useRef<ReactFlowInstance<FlowStepNodeType, Edge> | null>(null);
  const hoverStepId = moduleDrag?.hoverStepId ?? null;
  const isDraggingModule = moduleDrag?.isDraggingModule ?? false;
  const flowRelayoutGeneration = useUiStore((state) => state.flowRelayoutGeneration);
  const lastRelayoutApplied = useRef(flowRelayoutGeneration);
  /** 拖线已成功 onConnect 时，onConnectEnd 不再重复报「连不上」 */
  const connectSucceededRef = useRef(false);

  // sig / flowRelayoutGeneration 不在函数体里用到，但它们变了就必须重新读一遍落盘坐标
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const storedPositions = useMemo(() => loadStoredPositions(), [flowRelayoutGeneration, sig]);

  const flowPositionAt = useCallback((clientX: number, clientY: number) => {
    return rfRef.current?.screenToFlowPosition({ x: clientX, y: clientY }) ?? null;
  }, []);

  const dropDeps = useMemo(
    () => ({ appendFlowModule, insertFlowModuleAfter, insertFlowModuleBefore }),
    [appendFlowModule, insertFlowModuleAfter, insertFlowModuleBefore],
  );

  useFlowModuleDropRegistration(lockEdits, moduleDrag, dropDeps, selectNode, flowPositionAt);
  useFlowNoticeAutoDismiss(flowNotice, clearFlowNotice, lockEdits);

  const canConnect = !lockEdits && allowManualConnect;

  const effectiveDropTargetId = isDraggingModule ? hoverStepId : dropTargetId;
  const showModuleDragOver = isDraggingModule || moduleDragOver;

  const selectedIdSet = useMemo(() => new Set(selectedNodeIds), [selectedNodeIds]);

  const flowHeadId = useMemo(() => flowHeadStepId(steps), [steps]);

  const structural = useMemo(
    () => stepsToFlowCanvas(steps, storedPositions, null, null),
    [steps, storedPositions],
  );

  const [rfNodes, setRfNodes] = useNodesState<FlowStepNodeType>(structural.nodes);
  const [rfEdges, setRfEdges] = useEdgesState(structural.edges);
  /** 选中的连线（选中态由 xyflow 写进 edge.selected，经 onEdgesChange 回到 rfEdges） */
  const selectedEdges = useMemo(() => rfEdges.filter((edge) => edge.selected), [rfEdges]);
  const nodesRef = useRef(rfNodes);
  const prevStoredRef = useRef(storedPositions);
  const draggingIdsRef = useRef(new Set<string>());
  /** React Flow 最近一次上报的选中集合（排序后的 key）；null = 还没上报过 */
  const reportedSelectionRef = useRef<string | null>(null);

  useEffect(() => {
    nodesRef.current = rfNodes;
  }, [rfNodes]);

  useEffect(() => {
    if (lockEdits) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      const action = flowHistoryHotkey(event);
      if (!action) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      void (action === 'undo' ? undoFlow() : redoFlow());
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lockEdits, undoFlow, redoFlow]);

  useEffect(() => {
    setRfEdges(structural.edges);
  }, [structural.edges, setRfEdges]);

  useEffect(() => {
    if (draggingIdsRef.current.size > 0) {
      return;
    }
    // 落盘坐标变了的节点（插入模块时给后面的让位）要跟着动；其余节点保持 RF 里当前的位置
    const forcePositionIds = new Set<string>();
    const previous = prevStoredRef.current;
    for (const [id, pos] of Object.entries(storedPositions)) {
      const before = previous[id];
      if (!before || before.x !== pos.x || before.y !== pos.y) {
        forcePositionIds.add(id);
      }
    }
    prevStoredRef.current = storedPositions;
    setRfNodes((current) => {
      const resetPositions = lastRelayoutApplied.current !== flowRelayoutGeneration;
      if (resetPositions) {
        lastRelayoutApplied.current = flowRelayoutGeneration;
      }
      return mergeDerivedFlowNodes(current, structural.nodes, { resetPositions, forcePositionIds });
    });
  }, [structural.nodes, storedPositions, sig, flowRelayoutGeneration, setRfNodes]);

  useEffect(() => {
    if (draggingIdsRef.current.size > 0) {
      return;
    }
    // 选中是双向的（store ↔ React Flow 的选中监听）。只有 store 的选中集合和 React Flow 最近一次
    // 上报的不一样（= 别处程序化地改了选中）才往画布写，否则两边各自拿对方的旧值互相覆盖，死循环。
    const syncSelection = selectionKey(selectedNodeIds) !== reportedSelectionRef.current;
    setRfNodes((current) => {
      // 只有真的变了才产生新节点：否则每次都换一批新对象 → React Flow 重新同步 →
      // 选中监听再回写 store → 再来一轮（"Maximum update depth exceeded" 的来源）
      let changed = false;
      const next = current.map((node) => {
        const selected = syncSelection ? selectedIdSet.has(node.id) : Boolean(node.selected);
        const expanded = selectedNodeId === node.id;
        const running = runningStepIds.has(node.id);
        const failed = failedStepId === node.id;
        const title = flowStepTitle(node.data.step);
        if (
          Boolean(node.selected) === selected &&
          node.data.expanded === expanded &&
          node.data.running === running &&
          node.data.failed === failed &&
          node.data.title === title
        ) {
          return node;
        }
        changed = true;
        return { ...node, selected, data: { ...node.data, expanded, running, failed, title } };
      });
      return changed ? next : current;
    });
  }, [selectedNodeId, selectedNodeIds, runningStepIds, failedStepId, selectedIdSet, steps, setRfNodes]);

  useEffect(() => {
    if (flowRelayoutGeneration === 0) {
      return;
    }
    const frame = requestAnimationFrame(() => {
      void rfRef.current?.fitView({ padding: 0.14, duration: 220 });
    });
    return () => cancelAnimationFrame(frame);
  }, [flowRelayoutGeneration]);

  useEffect(() => {
    if (!focusNodeRequest || readOnly) {
      return;
    }
    const frame = requestAnimationFrame(() => {
      void rfRef.current?.fitView({
        nodes: [{ id: focusNodeRequest.nodeId }],
        padding: 0.35,
        maxZoom: 1.15,
        duration: 240,
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [focusNodeRequest, readOnly]);

  const handleNodesChange = useCallback(
    (changes: NodeChange<FlowStepNodeType>[]) => {
      // RF 在 props/选中态不同步时会误发 remove；删除只走 onNodesDelete + removeFlowSteps
      const safeChanges = changes.filter((change) => change.type !== 'remove');
      if (safeChanges.length === 0) {
        return;
      }
      setRfNodes((current) => {
        for (const change of safeChanges) {
          if (change.type === 'position' && change.dragging === true) {
            draggingIdsRef.current.add(change.id);
          }
          if (change.type === 'position' && change.dragging === false) {
            draggingIdsRef.current.delete(change.id);
          }
        }
        let next = applyNodeChanges(safeChanges, current);
        for (const change of safeChanges) {
          if (change.type === 'position' && change.dragging !== undefined) {
            next = next.map((node) =>
              node.id === change.id ? { ...node, dragging: change.dragging } : node,
            );
          }
        }
        nodesRef.current = next;
        return next;
      });
    },
    [setRfNodes],
  );

  const onNodeDragStop = useCallback<OnNodeDrag<FlowStepNodeType>>(
    (_event, node) => {
      // 只落盘**刚拖的这个节点**：以前把所有步骤的坐标整体回写，别处节点用的是画布上的
      // 临时坐标（可能是旧网格），一次拖拽就会把用户之前的手工摆位悄悄盖掉。
      const positionsMap = { ...loadStoredPositions() };
      const dragged = nodesRef.current.find((item) => item.id === node.id);
      if (dragged) {
        positionsMap[node.id] = dragged.position;
        storeStepPositions(positionsMap);
      }
      draggingIdsRef.current.clear();
      setRfNodes((current) => current.map((item) => ({ ...item, dragging: false })));
    },
    [setRfNodes],
  );

  const handleEdgesChange = useCallback(
    (changes: EdgeChange[]) => {
      const safe = changes.filter((change) => change.type !== 'remove');
      if (safe.length === 0) {
        return;
      }
      setRfEdges((current) => applyEdgeChanges(safe, current));
    },
    [setRfEdges],
  );
  const visibleEdges = useMemo(
    () =>
      rfEdges.map((edge) => {
        if (!edge.selected) {
          return edge;
        }
        const markerEnd =
          edge.markerEnd && typeof edge.markerEnd === 'object'
            ? { ...edge.markerEnd, color: 'var(--brand)' }
            : edge.markerEnd;
        return {
          ...edge,
          zIndex: 1000,
          markerEnd,
          style: {
            ...edge.style,
            stroke: 'var(--brand)',
            strokeWidth: 3,
          },
        };
      }),
    [rfEdges],
  );

  const onSelectionChange: OnSelectionChangeFunc = useCallback(
    ({ nodes: selectedNodes }) => {
      const ids = selectedNodes.map((node) => node.id);
      reportedSelectionRef.current = selectionKey(ids);
      setNodeSelection(ids);
    },
    [setNodeSelection],
  );

  return {
    steps,
    devices,
    activeId,
    deviceKind,
    selectNode,
    setNodeSelection,
    connectFlowSteps,
    disconnectFlowEdge,
    appendFlowModule,
    insertFlowModuleAfter,
    insertFlowModuleBefore,
    flowNotice,
    clearFlowNotice,
    reportFlowNotice,
    removeFlowSteps,
    removeFlowStepKeepingGap,
    undoFlow,
    redoFlow,
    wrapFlowSelectionInLoop,
    lockEdits,
    dropTargetId,
    setDropTargetId,
    moduleDragOver,
    setModuleDragOver,
    menu,
    setMenu,
    rfRef,
    isDraggingModule,
    connectSucceededRef,
    flowPositionAt,
    dropDeps,
    canConnect,
    effectiveDropTargetId,
    showModuleDragOver,
    flowHeadId,
    rfNodes,
    setRfNodes,
    setRfEdges,
    selectedEdges,
    handleNodesChange,
    onNodeDragStop,
    handleEdgesChange,
    visibleEdges,
    onSelectionChange,
    readOnly,
    selectedNodeIds,
  };
}

export type FlowCanvasState = ReturnType<typeof useFlowCanvasState>;
