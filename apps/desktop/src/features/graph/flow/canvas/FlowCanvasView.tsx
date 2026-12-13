/**
 * 画布视图（从 FlowCanvas.tsx 拆出）：React Flow 装配 + 顶部提示/连线操作浮层 + 右键菜单 +
 * 底部运行条。状态与交互分别在 canvas/ 下的两个 hook 里。
 */
import {
  Background,
  BackgroundVariant,
  ConnectionMode,
  Controls,
  MiniMap,
  PanOnScrollMode,
  ReactFlow,
  SelectionMode,
} from '@xyflow/react';
import { type ReactNode } from 'react';

import { GraphContextMenu } from '@/features/graph/GraphContextMenu';
import { flowEdgeContextMenu, flowPaneContextMenu } from '@/features/graph/flow/flow-context-menu';
import { FlowDropProvider } from '@/features/graph/flow/FlowDropContext';
import type { FlowStepNodeType } from '@/lib/flow/flow-layout';
import { acceptModuleDrag, isModuleDragEvent } from '@/features/graph/flow/module-drag';
import { FlowRunStrip } from '@/features/graph/flow/FlowRunStrip';
import { RunDebugBar } from '@/features/graph/flow/RunDebugBar';
import { DISCONNECT_NOTICE, nodeTypes } from '@/features/graph/flow/canvas/flow-canvas-utils';
import { useFlowCanvasInteractions } from '@/features/graph/flow/canvas/use-flow-canvas-interactions';
import { useFlowCanvasState } from '@/features/graph/flow/canvas/use-flow-canvas-state';
import type { FlowModulePointerDragContextValue } from '@/features/graph/flow/flow-module-pointer-drag';
import { cn } from '@/lib/utils';
import type { GraphData } from '@/types';

export function FlowCanvasView({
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
}): ReactNode {
  const state = useFlowCanvasState({ graph, readOnly, allowManualConnect, moduleDrag });
  const actions = useFlowCanvasInteractions(state);
  const {
    lockEdits,
    flowNotice,
    clearFlowNotice,
    selectedEdges,
    menu,
    setMenu,
    rfNodes,
    visibleEdges,
    handleNodesChange,
    onNodeDragStop,
    handleEdgesChange,
    canConnect,
    connectSucceededRef,
    connectFlowSteps,
    selectNode,
    setRfNodes,
    setNodeSelection,
    setDropTargetId,
    flowHeadId,
    removeFlowSteps,
    disconnectFlowEdge,
    reportFlowNotice,
    onSelectionChange,
    showModuleDragOver,
    effectiveDropTargetId,
    deviceKind,
    selectedNodeIds,
    rfRef,
  } = state;
  const {
    disconnectSelectedEdges,
    isValidConnection,
    handleConnectEnd,
    handleModuleDrop,
    handleModuleDragOver,
    handleModuleDragLeave,
    flowPointAt,
    pickModule,
    openNodeContextMenu,
    openSelectionMenu,
    disconnectEdge,
  } = actions;

  return (
    <FlowDropProvider dropTargetId={effectiveDropTargetId} setDropTargetId={setDropTargetId}>
      <div
        data-testid="flow-canvas"
        className={cn(
          'relative h-full min-w-0 flex-1 bg-canvas',
          showModuleDragOver && 'ring-1 ring-inset ring-brand/40',
        )}
        onDragOverCapture={lockEdits ? undefined : handleModuleDragOver}
        onDragLeaveCapture={lockEdits ? undefined : handleModuleDragLeave}
        onDropCapture={lockEdits ? undefined : handleModuleDrop}
        onContextMenuCapture={
          lockEdits
            ? undefined
            : (event) => {
                // Tauri / WebView2 默认「返回 / 刷新」菜单；必须在捕获阶段拦掉
                event.preventDefault();
              }
        }
      >
        {!readOnly && flowNotice ? (
          <div
            role="status"
            data-testid="flow-notice"
            className="pointer-events-auto absolute left-1/2 top-8 z-20 max-w-[80%] -translate-x-1/2 cursor-pointer rounded-sm border border-line bg-panel px-2 py-1 text-badge text-failed"
            onClick={() => clearFlowNotice(flowNotice.id)}
            title="点击关闭"
          >
            {flowNotice.text}
          </div>
        ) : null}
        {!lockEdits && selectedEdges.length > 0 ? (
          <div
            data-testid="flow-edge-actions"
            className="absolute right-2 top-2 z-20 flex items-center gap-2 rounded-sm border border-line bg-panel px-2 py-1 shadow-sm"
          >
            <span className="text-badge text-dim">已选 {selectedEdges.length} 条连线</span>
            <button
              type="button"
              onClick={disconnectSelectedEdges}
              title="断开选中的连线：下游模块变成「未接入」（位置不变），不会被自动接上"
              className="rounded-sm border border-line px-1.5 py-0.5 text-badge text-fg transition-colors hover:border-failed hover:text-failed"
            >
              断开
            </button>
          </div>
        ) : null}
        {menu && <GraphContextMenu anchor={menu} onClose={() => setMenu(null)} />}
        <ReactFlow
          className="h-full w-full"
          nodes={rfNodes}
          edges={visibleEdges}
          defaultEdgeOptions={{ interactionWidth: 28 }}
          onEdgesChange={lockEdits ? undefined : handleEdgesChange}
          onEdgeContextMenu={
            lockEdits
              ? undefined
              : (event, edge) => {
                  event.preventDefault();
                  setMenu(
                    flowEdgeContextMenu(
                      { x: event.clientX, y: event.clientY },
                      flowPointAt(event.clientX, event.clientY),
                      edge.id,
                      () => {
                        setMenu(null);
                        void disconnectEdge(edge).then((disconnected) => {
                          if (disconnected) {
                            reportFlowNotice(DISCONNECT_NOTICE);
                          }
                        });
                      },
                    ),
                  );
                }
          }
          nodeTypes={nodeTypes}
          nodesDraggable={!lockEdits}
          nodesConnectable={canConnect}
          edgesFocusable={!lockEdits}
          edgesReconnectable={false}
          elementsSelectable={!readOnly}
          onInit={(instance) => {
            rfRef.current = instance;
          }}
          onNodesChange={handleNodesChange}
          onNodeDragStop={lockEdits ? undefined : onNodeDragStop}
          onSelectionChange={readOnly ? undefined : onSelectionChange}
          selectionKeyCode="Shift"
          selectionOnDrag={false}
          selectionMode={SelectionMode.Partial}
          multiSelectionKeyCode={['Control', 'Meta']}
          // 点一下输出口、再点一下输入口也能连线（xyflow 的 connectOnClick）
          connectOnClick={canConnect}
          isValidConnection={canConnect ? isValidConnection : undefined}
          onConnectEnd={canConnect ? handleConnectEnd : undefined}
          onClickConnectEnd={canConnect ? handleConnectEnd : undefined}
          onConnect={
            canConnect
              ? (connection) => {
                  if (connection.source && connection.target) {
                    connectSucceededRef.current = true;
                    void connectFlowSteps(
                      connection.source,
                      connection.target,
                      connection.sourceHandle,
                      connection.targetHandle ?? 'in',
                    );
                  }
                }
              : undefined
          }
          onNodeClick={
            readOnly
              ? undefined
              : (event, node) => {
                  if (!event.shiftKey && !event.ctrlKey && !event.metaKey) {
                    selectNode(node.id);
                    setRfNodes((current) =>
                      current.map((item) => ({ ...item, selected: item.id === node.id })),
                    );
                  }
                }
          }
          onNodeDoubleClick={
            readOnly
              ? undefined
              : (_event, node) => {
                  selectNode(node.id);
                }
          }
          onPaneClick={
            readOnly
              ? undefined
              : () => {
                  setNodeSelection([]);
                  setRfNodes((current) => current.map((item) => ({ ...item, selected: false })));
                  setDropTargetId(null);
                  setMenu(null);
                }
          }
          onDragOver={(event) => {
            if (isModuleDragEvent(event)) {
              acceptModuleDrag(event);
              setDropTargetId(null);
            }
          }}
          onPaneContextMenu={
            lockEdits
              ? undefined
              : (event) => {
                  event.preventDefault();
                  const screen = { x: event.clientX, y: event.clientY };
                  const flow = flowPointAt(event.clientX, event.clientY);
                  if (selectedNodeIds.length >= 2) {
                    openSelectionMenu(screen, flow, selectedNodeIds);
                    return;
                  }
                  setMenu(
                    flowPaneContextMenu(
                      screen,
                      flow,
                      (module) => pickModule(module, undefined, flow),
                      deviceKind,
                    ),
                  );
                }
          }
          onSelectionContextMenu={
            lockEdits
              ? undefined
              : (event, nodes) => {
                  event.preventDefault();
                  const screen = { x: event.clientX, y: event.clientY };
                  const flow = flowPointAt(event.clientX, event.clientY);
                  const ids = nodes.map((node) => node.id);
                  if (ids.length >= 2) {
                    openSelectionMenu(screen, flow, ids);
                    return;
                  }
                  if (ids.length === 1) {
                    openNodeContextMenu(event, nodes[0] as FlowStepNodeType);
                  }
                }
          }
          onNodeContextMenu={lockEdits ? undefined : (event, node) => openNodeContextMenu(event, node)}
          onBeforeDelete={
            lockEdits
              ? undefined
              : ({ nodes, edges }) =>
                  Promise.resolve({
                    nodes: flowHeadId ? nodes.filter((node) => node.id !== flowHeadId) : nodes,
                    edges,
                  })
          }
          onNodesDelete={
            lockEdits
              ? undefined
              : (nodes) => {
                  void removeFlowSteps(nodes.map((node) => node.id));
                }
          }
          onEdgesDelete={
            lockEdits
              ? undefined
              : (edges) => {
                  for (const edge of edges) {
                    void disconnectFlowEdge(edge.source, edge.target, edge.sourceHandle, edge.targetHandle);
                  }
                }
          }
          connectionMode={ConnectionMode.Strict}
          connectionRadius={24}
          fitView
          minZoom={0.3}
          maxZoom={1.6}
          // 滚轮/双指滑动默认是缩放：很容易一滑就把整张图放得很大，而且缩放过程中
          // 文字会不断重新栅格化（看起来像"闪烁/抖动"）。改成滚动 = 平移；
          // 缩放用双指捏合或按住 ⌘ 再滚。
          zoomOnScroll={false}
          panOnScroll
          panOnScrollMode={PanOnScrollMode.Free}
          zoomOnDoubleClick={false}
          // 字段/按钮上已经有 nodrag：在这些控件上滚轮不该平移画布（滚数字输入框时尤其明显）
          noWheelClassName="nodrag"
          deleteKeyCode={lockEdits ? null : ['Delete', 'Backspace']}
          proOptions={{ hideAttribution: true }}
        >
          <Background variant={BackgroundVariant.Dots} gap={16} size={1} color="#262b36" />
          <MiniMap
            pannable
            zoomable
            position="bottom-right"
            style={{
              width: 148,
              height: 104,
              bottom: 8,
              right: 8,
              background: 'var(--bg-panel)',
              border: '1px solid var(--border)',
            }}
            nodeColor="#8b95a7"
          />
          <Controls showInteractive={false} position="bottom-right" style={{ bottom: 8, right: 164 }} />
        </ReactFlow>
        <FlowRunStrip readOnly={readOnly} />
        <RunDebugBar readOnly={readOnly} />
      </div>
    </FlowDropProvider>
  );
}
