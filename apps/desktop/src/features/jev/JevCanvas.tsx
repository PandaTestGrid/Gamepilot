/**
 * Jev 积木画布：React Flow，可拖拽、可连线、可删除。
 *
 * 连线只允许「问题 answer → 动作 target/direction / 停止 stop」，非法连接在拖拽时就不放行。
 * 节点坐标是界面私有记忆（`jev-positions`），按工作流目录存 localStorage。
 */
import '@xyflow/react/dist/style.css';

import {
  Background,
  BackgroundVariant,
  Controls,
  type Connection,
  type Edge,
  type EdgeChange,
  MarkerType,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type NodeChange,
} from '@xyflow/react';
import { type ReactNode, useCallback, useEffect, useMemo, useRef } from 'react';

import { useJevBlockDrag } from '@/features/jev/JevBlockDrag';
import {
  JevActionNode,
  JevQuestionNode,
  JevStopNode,
  type JevFlowNode,
} from '@/features/jev/JevNodes';
import {
  defaultJevPositions,
  loadJevPositions,
  saveJevPositions,
  type JevPosition,
} from '@/features/jev/jev-positions';
import type {
  JevBlock,
  JevBlockPreset,
  JevConnectionInput,
  JevEdgePort,
  JevGraph,
} from '@/lib/jev/jev-compile';

const nodeTypes = {
  jevQuestion: JevQuestionNode,
  jevAction: JevActionNode,
  jevStop: JevStopNode,
};

function flowTypeOf(block: JevBlock): 'jevQuestion' | 'jevAction' | 'jevStop' {
  return block.kind === 'question' ? 'jevQuestion' : block.kind === 'action' ? 'jevAction' : 'jevStop';
}

function positionsOf(nodes: readonly JevFlowNode[]): Record<string, JevPosition> {
  const result: Record<string, JevPosition> = {};
  for (const node of nodes) {
    result[node.id] = { x: node.position.x, y: node.position.y };
  }
  return result;
}

export interface JevCanvasProps {
  readonly graph: JevGraph;
  readonly selectedId: string | null;
  /** 运行中高亮最近执行的积木 */
  readonly activeId?: string | null;
  readonly workflowRoot: string;
  /** 运行/保存中：不能拖、不能连、不能删 */
  readonly locked?: boolean;
  readonly onSelect: (id: string | null) => void;
  readonly onConnect: (input: JevConnectionInput) => void;
  readonly onRemoveEdge: (id: string) => void;
  readonly onRemoveBlock: (id: string) => void;
  /** 从模块栏拖到画布：按落点插入（坐标是画布坐标）。 */
  readonly onAddAt?: (preset: JevBlockPreset, position: JevPosition) => void;
  /** 卡片上直接改字段 */
  readonly onPatchBlock?: (id: string, patch: Record<string, unknown>) => void;
  /** 本轮运行里模型对各问题的回答（questionId = 积木 id） */
  readonly answers?: Readonly<Record<string, { value: string; confidence: number }>>;
}

function JevCanvasInner({
  graph,
  selectedId,
  activeId = null,
  workflowRoot,
  locked = false,
  onSelect,
  onConnect,
  onRemoveEdge,
  onRemoveBlock,
  onAddAt,
  onPatchBlock,
  answers,
}: JevCanvasProps): ReactNode {
  const { fitView, screenToFlowPosition } = useReactFlow();
  const { registerBlockDropHandler } = useJevBlockDrag();
  const wrapperRef = useRef<HTMLDivElement>(null);
  const skipFitRef = useRef(false);
  const [nodes, setNodes, applyNodeChanges] = useNodesState<JevFlowNode>([]);
  const [edges, setEdges, applyEdgeChanges] = useEdgesState<Edge>([]);
  const handlers = useRef({ onSelect, onConnect, onRemoveEdge, onRemoveBlock, onAddAt, onPatchBlock });
  useEffect(() => {
    handlers.current = { onSelect, onConnect, onRemoveEdge, onRemoveBlock, onAddAt, onPatchBlock };
  }, [onSelect, onConnect, onRemoveEdge, onRemoveBlock, onAddAt, onPatchBlock]);

  // 模块栏拖进来：画布自己把屏幕坐标换算成画布坐标，再交给面板插入积木。
  useEffect(() => {
    registerBlockDropHandler((preset, clientX, clientY) => {
      const rect = wrapperRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0 || rect.height <= 0) {
        return;
      }
      if (
        clientX < rect.left ||
        clientX > rect.right ||
        clientY < rect.top ||
        clientY > rect.bottom
      ) {
        return;
      }
      if (!locked) {
        // 拖进来的积木已经在落点上，不要再 fitView 把整个画布缩放一遍。
        skipFitRef.current = true;
        handlers.current.onAddAt?.(preset, screenToFlowPosition({ x: clientX, y: clientY }));
      }
    });
    return () => registerBlockDropHandler(null);
  }, [registerBlockDropHandler, screenToFlowPosition, locked]);

  const blockMap = useMemo(() => new Map(graph.blocks.map((block) => [block.id, block])), [graph.blocks]);
  const defaults = useMemo(() => defaultJevPositions(graph.blocks), [graph.blocks]);
  const connectedPorts = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const edge of graph.edges) {
      const handles = map.get(edge.target) ?? new Set<string>();
      handles.add(edge.targetHandle);
      map.set(edge.target, handles);
    }
    return map;
  }, [graph.edges]);

  const buildNodes = useCallback(
    (positionOf: (id: string, fallback: JevPosition) => JevPosition): JevFlowNode[] =>
      graph.blocks.map((block) => {
        const handles = connectedPorts.get(block.id) ?? new Set<string>();
        // 目标/起点/终点/方向依赖问题答案、又没接线：卡上直接标出来，不用去右栏才发现。
        const missingAnswer =
          block.kind === 'action' &&
          ((block.actionKind === 'tap' && block.targetKind === 'answer' && !handles.has('target')) ||
            (block.actionKind === 'swipe' &&
              ((block.fromKind === 'answer' && !handles.has('from')) ||
                (block.toKind === 'answer' && !handles.has('to')) ||
                (block.directionKind === 'answer' && !handles.has('direction')))));
        return {
          id: block.id,
          type: flowTypeOf(block),
          position: positionOf(block.id, defaults[block.id] ?? { x: 0, y: 0 }),
          data: {
            block,
            locked,
            missingAnswer,
            active: block.id === activeId,
            onSelect: () => handlers.current.onSelect(block.id),
            onRemove: () => handlers.current.onRemoveBlock(block.id),
            onPatch: (patch) => handlers.current.onPatchBlock?.(block.id, patch),
            answer: answers?.[block.id] ?? null,
          },
        };
      }),
    [graph.blocks, defaults, locked, connectedPorts, activeId, answers],
  );

  useEffect(() => {
    const stored = loadJevPositions(workflowRoot);
    setNodes((current) => {
      const currentPositions = new Map(current.map((node) => [node.id, node.position]));
      const built = buildNodes(
        (id, fallback) => currentPositions.get(id) ?? stored[id] ?? fallback,
      );
      return built.map((node) => ({ ...node, selected: node.id === selectedId }));
    });
  }, [buildNodes, setNodes, workflowRoot, selectedId]);

  const flowEdges = useMemo<Edge[]>(
    () =>
      graph.edges.map((edge) => ({
        id: edge.id,
        source: edge.source,
        target: edge.target,
        sourceHandle: edge.sourceHandle,
        targetHandle: edge.targetHandle,
        type: 'smoothstep',
        markerEnd: { type: MarkerType.ArrowClosed, width: 12, height: 12 },
        style: { stroke: 'var(--border-strong, var(--border))' },
        selectable: !locked,
      })),
    [graph.edges, locked],
  );

  useEffect(() => {
    setEdges(flowEdges);
  }, [flowEdges, setEdges]);

  // 新积木加进来时把它和整张图框进视口（已有节点位置不变）
  const blockCount = graph.blocks.length;
  const fittedCount = useRef(blockCount);
  useEffect(() => {
    if (blockCount === 0 || fittedCount.current === blockCount) {
      return;
    }
    fittedCount.current = blockCount;
    if (skipFitRef.current) {
      skipFitRef.current = false;
      return;
    }
    requestAnimationFrame(() => {
      void fitView({ padding: 0.2 });
    });
  }, [blockCount, fitView]);

  const isValidConnection = useCallback(
    (connection: Connection | Edge): boolean => {
      const source = blockMap.get(connection.source);
      const target = blockMap.get(connection.target);
      if (!source || source.kind !== 'question' || !target) {
        return false;
      }
      if (connection.sourceHandle && connection.sourceHandle !== 'answer') {
        return false;
      }
      if (target.kind === 'stop') {
        return source.mode === 'noul' && connection.targetHandle === 'stop';
      }
      if (target.kind !== 'action' || source.mode !== 'choice') {
        return false;
      }
      if (target.actionKind === 'tap') {
        return connection.targetHandle === 'target';
      }
      if (target.actionKind === 'swipe') {
        return (
          connection.targetHandle === 'direction' ||
          connection.targetHandle === 'from' ||
          connection.targetHandle === 'to'
        );
      }
      return false;
    },
    [blockMap],
  );

  const nodesRef = useRef(nodes);
  useEffect(() => {
    nodesRef.current = nodes;
  }, [nodes]);

  const onNodeDragStop = useCallback(() => {
    saveJevPositions(workflowRoot, positionsOf(nodesRef.current));
  }, [workflowRoot]);

  return (
    <div ref={wrapperRef} className="relative h-full min-h-0 bg-canvas" data-testid="jev-canvas">
      <ReactFlow<JevFlowNode>
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        fitView
        minZoom={0.2}
        nodesDraggable={!locked}
        nodesConnectable={!locked}
        elementsSelectable
        edgesFocusable
        deleteKeyCode={locked ? null : ['Backspace', 'Delete']}
        proOptions={{ hideAttribution: true }}
        onNodesChange={(changes: NodeChange<JevFlowNode>[]) => applyNodeChanges(changes)}
        onEdgesChange={(changes: EdgeChange<Edge>[]) => applyEdgeChanges(changes)}
        isValidConnection={isValidConnection}
        onConnect={(connection: Connection) => {
          const targetHandle = connection.targetHandle;
          if (!targetHandle) {
            return;
          }
          handlers.current.onConnect({
            source: connection.source,
            target: connection.target,
            targetHandle: targetHandle as JevEdgePort,
          });
        }}
        onNodesDelete={(deleted) => deleted.forEach((node) => handlers.current.onRemoveBlock(node.id))}
        onEdgesDelete={(deleted) => deleted.forEach((edge) => handlers.current.onRemoveEdge(edge.id))}
        onNodeClick={(_event, node) => handlers.current.onSelect(node.id)}
        onNodeDragStop={onNodeDragStop}
        onPaneClick={() => handlers.current.onSelect(null)}
      >
        <Background variant={BackgroundVariant.Dots} gap={16} size={1} color="#262b36" />
        <Controls showInteractive={false} />
      </ReactFlow>
    </div>
  );
}

export function JevCanvas(props: JevCanvasProps): ReactNode {
  return (
    <ReactFlowProvider>
      <JevCanvasInner {...props} />
    </ReactFlowProvider>
  );
}
