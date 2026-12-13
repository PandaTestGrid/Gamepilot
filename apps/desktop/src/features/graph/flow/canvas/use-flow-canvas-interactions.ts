/**
 * 画布交互（从 FlowCanvas.tsx 拆出）：断开连线、拖放模块、连线校验/拒绝提示、
 * 空白/节点/多选右键菜单。
 */
import {
  type Connection,
  type Edge,
  type FinalConnectionState,
} from '@xyflow/react';
import { useCallback } from 'react';

import { DISCONNECT_NOTICE } from '@/features/graph/flow/canvas/flow-canvas-utils';
import type { FlowCanvasState } from '@/features/graph/flow/canvas/use-flow-canvas-state';
import {
  flowNodeContextMenu,
  flowSelectionContextMenu,
} from '@/features/graph/flow/flow-context-menu';
import { resolveModuleDropTarget } from '@/lib/flow/flow-drop-target';
import type { FlowStepNodeType } from '@/lib/flow/flow-layout';
import {
  applyModuleDrop,
  flowConnectionRejectReason,
  isFlowConnectionAllowed,
} from '@/lib/flow/flow-mutations';
import { isBlockHead } from '@/lib/flow/flow-structure';
import {
  acceptModuleDrag,
  isModuleDragEvent,
  readModuleDragData,
  setDraggingModule,
} from '@/features/graph/flow/module-drag';
import { devLog } from '@/lib/rpc';
import { activeDevice } from '@/stores/device.store';
import { useSessionStore } from '@/stores/session.store';
import { useUiStore } from '@/stores/ui.store';

export function useFlowCanvasInteractions(state: FlowCanvasState) {
  const {
    steps,
    selectedNodeIds,
    activeId,
    deviceKind,
    devices,
    rfRef,
    flowPositionAt,
    dropDeps,
    selectedEdges,
    setRfEdges,
    selectNode,
    setNodeSelection,
    reportFlowNotice,
    disconnectFlowEdge,
    removeFlowSteps,
    removeFlowStepKeepingGap,
    wrapFlowSelectionInLoop,
    appendFlowModule,
    insertFlowModuleAfter,
    setMenu,
    setDropTargetId,
    setModuleDragOver,
    connectSucceededRef,
  } = state;
  /** 断开画布上的一条线：下游就地变「未接入」，不重排、也不会自动接回上游 */
  const disconnectEdge = useCallback(
    async (edge: Edge): Promise<boolean> => {
      const reason = await disconnectFlowEdge(edge.source, edge.target, edge.sourceHandle, edge.targetHandle);
      return reason === null;
    },
    [disconnectFlowEdge],
  );

  const clearEdgeSelection = useCallback(() => {
    setRfEdges((current) => current.map((edge) => (edge.selected ? { ...edge, selected: false } : edge)));
  }, [setRfEdges]);

  const disconnectSelectedEdges = useCallback(() => {
    if (selectedEdges.length === 0) {
      return;
    }
    const targets = selectedEdges;
    clearEdgeSelection();
    void (async () => {
      let failed = 0;
      for (const edge of targets) {
        if (!(await disconnectEdge(edge))) {
          failed += 1;
        }
      }
      if (failed === 0) {
        reportFlowNotice(DISCONNECT_NOTICE);
      }
    })();
  }, [clearEdgeSelection, disconnectEdge, reportFlowNotice, selectedEdges]);
  const handleModuleDrop = useCallback(
    (event: React.DragEvent) => {
      if (!isModuleDragEvent(event)) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const module = readModuleDragData(event.dataTransfer);
      setDraggingModule(null);
      if (!module) {
        return;
      }
      setDropTargetId(null);
      setModuleDragOver(false);
      const target = resolveModuleDropTarget(event.clientX, event.clientY);
      void applyModuleDrop(target, module, flowPositionAt(event.clientX, event.clientY), dropDeps).then(
        (newId) => {
          if (newId) {
            selectNode(newId);
          }
        },
      );
    },
    [dropDeps, flowPositionAt, selectNode, setDropTargetId, setModuleDragOver],
  );

  const handleModuleDragOver = useCallback((event: React.DragEvent) => {
    if (!isModuleDragEvent(event)) {
      return;
    }
    acceptModuleDrag(event);
    setModuleDragOver(true);
  }, [setModuleDragOver]);

  const handleModuleDragLeave = useCallback((event: React.DragEvent) => {
    if (event.currentTarget === event.target) {
      setModuleDragOver(false);
      setDropTargetId(null);
    }
  }, [setDropTargetId, setModuleDragOver]);

  const notifyConnectionReject = useCallback(
    (sourceId: string, targetId: string, sourceHandle?: string | null, targetHandle?: string | null) => {
      const reason = flowConnectionRejectReason(steps, sourceId, targetId, sourceHandle, targetHandle);
      if (!reason) {
        return;
      }
      devLog(`连线被拒绝: ${reason}`);
      reportFlowNotice(reason);
    },
    [reportFlowNotice, steps],
  );

  /** 拖线时就判定能不能连（非法的不会高亮、松手也不生效），和松手后的结构校验同一套规则 */
  const isValidConnection = useCallback(
    (connection: Edge | Connection): boolean => {
      if (!connection.source || !connection.target) {
        return false;
      }
      return isFlowConnectionAllowed(
        steps,
        connection.source,
        connection.target,
        connection.sourceHandle,
        connection.targetHandle ?? 'in',
      );
    },
    [steps],
  );

  const handleConnectEnd = useCallback(
    (_event: MouseEvent | TouchEvent, state: FinalConnectionState) => {
      if (connectSucceededRef.current) {
        connectSucceededRef.current = false;
        return;
      }
      const fromId = state.fromNode?.id;
      const toId = state.toNode?.id;
      if (!fromId || !toId || state.isValid) {
        return;
      }
      notifyConnectionReject(fromId, toId, state.fromHandle?.id ?? null, state.toHandle?.id ?? 'in');
    },
    [connectSucceededRef, notifyConnectionReject],
  );

  const pickModule = useCallback(
    (
      module: Parameters<typeof appendFlowModule>[0],
      afterId?: string,
      position?: { x: number; y: number },
    ) => {
      setMenu(null);
      const task = afterId
        ? insertFlowModuleAfter(afterId, module)
        : appendFlowModule(module, position ? { position } : undefined);
      void task.then((newId) => {
        if (newId) {
          selectNode(newId);
        }
      });
    },
    [appendFlowModule, insertFlowModuleAfter, selectNode, setMenu],
  );

  const flowPointAt = useCallback((clientX: number, clientY: number) => {
    return rfRef.current?.screenToFlowPosition({ x: clientX, y: clientY }) ?? { x: 0, y: 0 };
  }, [rfRef]);
  const openSelectionMenu = useCallback(
    (screen: { x: number; y: number }, flow: { x: number; y: number }, ids: readonly string[]) => {
      if (ids.length < 2) {
        return;
      }
      setMenu(
        flowSelectionContextMenu(
          screen,
          flow,
          ids.length,
          () => {
            setMenu(null);
            setNodeSelection(ids);
            void wrapFlowSelectionInLoop();
          },
          () => {
            setMenu(null);
            void removeFlowSteps(ids);
          },
        ),
      );
    },
    [removeFlowSteps, setNodeSelection, setMenu, wrapFlowSelectionInLoop],
  );

  const openNodeContextMenu = useCallback(
    (event: React.MouseEvent, node: FlowStepNodeType) => {
      event.preventDefault();
      const screen = { x: event.clientX, y: event.clientY };
      const flow = flowPointAt(event.clientX, event.clientY);
      if (selectedNodeIds.length >= 2 && selectedNodeIds.includes(node.id)) {
        openSelectionMenu(screen, flow, selectedNodeIds);
        return;
      }
      const hasBreakpoint = activeId
        ? (useSessionStore.getState().breakpoints[activeId] ?? []).includes(node.id)
        : false;
      setMenu(
        flowNodeContextMenu(
          screen,
          flow,
          node.id,
          node.data.title,
          (module) => pickModule(module, node.id),
          () => {
            selectNode(node.id);
            useUiStore.getState().openFlowConfig();
            setMenu(null);
          },
          deviceKind,
          activeId && activeDevice(devices, activeId)?.status === 'connected'
            ? () => {
                setMenu(null);
                void useSessionStore.getState().startRun(activeId, node.id);
              }
            : undefined,
          !node.data.isTrigger
            ? () => {
                setMenu(null);
                void removeFlowSteps([node.id]);
              }
            : undefined,
          !node.data.isTrigger && !isBlockHead(node.data.step.type)
            ? () => {
                setMenu(null);
                void removeFlowStepKeepingGap(node.id);
              }
            : undefined,
          hasBreakpoint,
          activeId
            ? () => {
                setMenu(null);
                void useSessionStore.getState().setStepBreakpoint(activeId, node.id, !hasBreakpoint);
              }
            : undefined,
        ),
      );
    },
    [
      activeId,
      deviceKind,
      devices,
      flowPointAt,
      openSelectionMenu,
      pickModule,
      removeFlowStepKeepingGap,
      removeFlowSteps,
      selectNode,
      selectedNodeIds,
      setMenu,
    ],
  );

  return {
    disconnectEdge,
    disconnectSelectedEdges,
    handleModuleDrop,
    handleModuleDragOver,
    handleModuleDragLeave,
    handleConnectEnd,
    isValidConnection,
    openSelectionMenu,
    openNodeContextMenu,
    flowPointAt,
    pickModule,
  };
}
