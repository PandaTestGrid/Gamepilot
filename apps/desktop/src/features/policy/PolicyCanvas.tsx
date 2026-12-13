/**
 * 策略树画布：React Flow 视图（可拖拽 + 自动排列 + 右键菜单 + 折叠）。
 *
 * 树结构（父子/连线）由数据决定，节点位置是界面私有记忆（`policy-positions`，拖动时节流落盘）。
 * 布局只随文档/折叠变化；运行状态与耗时由 `policy-node-data` 单独注入，
 * 轮询不会触发重新布局或整棵树重渲染。
 */
import '@xyflow/react/dist/style.css';

import {
  Background,
  BackgroundVariant,
  Controls,
  ReactFlow,
  ReactFlowProvider,
  useNodesState,
  useReactFlow,
  useViewport,
} from '@xyflow/react';
import { type NodeChange } from '@xyflow/react';
import {
  type DragEvent as ReactDragEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { PolicyContextMenu, type PolicyMenuAnchor } from '@/features/policy/PolicyContextMenu';
import { PolicyNodeCard } from '@/features/policy/PolicyNodeCard';
import { buildPolicyNodeMenu, type PolicyMenuItem } from '@/features/policy/policy-context-menu';
import {
  layoutPolicy,
  POLICY_NODE_WIDTH,
  type PolicyFlowNode,
} from '@/lib/policy/policy-layout';
import { readPolicyDragType } from '@/lib/policy/policy-dnd';
import { resolvePolicyDrop } from '@/lib/policy/policy-drop-action';
import { findPolicyNode, findPolicyParent } from '@/lib/policy/policy-model';
import { canAcceptChild, policyNodeDisplayLabel } from '@/lib/policy/policy-meta';
import {
  POLICY_IDLE_RUNTIME,
  policyRuntimeFor,
  syncPolicyFlowNodes,
} from '@/lib/policy/policy-node-data';
import {
  clearPolicyPositions,
  createPolicyPositionWriter,
  loadPolicyPositions,
  type PolicyPosition,
} from '@/lib/policy/policy-positions';
import type { PolicyDoc, PolicyRuntimeMap, PolicyStatusMap } from '@/lib/policy/types';

const nodeTypes = { policyNode: PolicyNodeCard };

export interface PolicyCanvasProps {
  readonly doc: PolicyDoc;
  readonly selectedId: string | null;
  readonly statusById: PolicyStatusMap;
  readonly runtimeById: PolicyRuntimeMap;
  readonly collapsedIds: ReadonlySet<string>;
  readonly recognizerLabels: readonly string[];
  readonly workflowRoot: string;
  /** 运行/保存中：卡片内控件只读 */
  readonly locked?: boolean;
  /** 每次 +1 时清空记忆并按树形重新排列 */
  readonly autoLayoutToken: number;
  /** 有可粘贴的子树（右键菜单据此启用「粘贴」） */
  readonly clipboardAvailable?: boolean;
  readonly onSelect: (id: string | null) => void;
  readonly onChangeNode: (id: string, params: Record<string, unknown>) => void;
  readonly onToggleCollapse: (id: string) => void;
  readonly onAddChild: (parentId: string, type: string) => void;
  readonly onCopyNode: (id: string) => void;
  readonly onPasteNode: (parentId: string | null) => void;
  readonly onRemoveNode: (id: string) => void;
  readonly onReparentNode: (id: string, parentId: string) => void;
  /** 拖动结束后按画布从左到右的位置重排同级（左边先执行） */
  readonly onReorderChildren: (parentId: string, orderedIds: readonly string[]) => void;
  /** 空装饰节点拖到别的节点上：把目标包成子节点（结果取反 → 识别条件） */
  readonly onWrapNode: (decoratorId: string, targetId: string) => void;
  readonly onReportError: (message: string) => void;
}

interface NodeActions {
  readonly onSelect: () => void;
  readonly onChange: (params: Record<string, unknown>) => void;
  readonly onToggleCollapse: () => void;
}

interface OpenMenu {
  readonly anchor: PolicyMenuAnchor;
  readonly items: readonly PolicyMenuItem[];
}

function positionsOf(nodes: readonly PolicyFlowNode[]): Record<string, PolicyPosition> {
  const result: Record<string, PolicyPosition> = {};
  for (const node of nodes) {
    result[node.id] = { x: node.position.x, y: node.position.y };
  }
  return result;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName.toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || target.isContentEditable;
}

function PolicyCanvasInner({
  doc,
  selectedId,
  statusById,
  runtimeById,
  collapsedIds,
  recognizerLabels,
  workflowRoot,
  locked = false,
  autoLayoutToken,
  clipboardAvailable = false,
  onSelect,
  onChangeNode,
  onToggleCollapse,
  onAddChild,
  onCopyNode,
  onPasteNode,
  onRemoveNode,
  onReparentNode,
  onReorderChildren,
  onWrapNode,
  onReportError,
}: PolicyCanvasProps): ReactNode {
  const layout = useMemo(() => layoutPolicy(doc, { collapsedIds }), [doc, collapsedIds]);
  const { fitView, getNodes, screenToFlowPosition } = useReactFlow();
  const { zoom } = useViewport();
  const [nodes, setNodes, applyChanges] = useNodesState<PolicyFlowNode>([]);
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);

  const handlers = useRef({
    onSelect,
    onChangeNode,
    onToggleCollapse,
    onAddChild,
    onCopyNode,
    onPasteNode,
    onRemoveNode,
    onReparentNode,
    onReorderChildren,
    onWrapNode,
    onReportError,
  });
  useEffect(() => {
    handlers.current = {
      onSelect,
      onChangeNode,
      onToggleCollapse,
      onAddChild,
      onCopyNode,
      onPasteNode,
      onRemoveNode,
      onReparentNode,
      onReorderChildren,
      onWrapNode,
      onReportError,
    };
  }, [
    onSelect,
    onChangeNode,
    onToggleCollapse,
    onAddChild,
    onCopyNode,
    onPasteNode,
    onRemoveNode,
    onReparentNode,
    onReorderChildren,
    onWrapNode,
    onReportError,
  ]);

  /** 每个节点一份稳定的回调对象（React Flow data 不因父组件重渲染而换引用）。 */
  const actionCache = useRef(new Map<string, NodeActions>());
  const actionsFor = useCallback((id: string): NodeActions => {
    const cached = actionCache.current.get(id);
    if (cached) {
      return cached;
    }
    const created: NodeActions = {
      onSelect: () => handlers.current.onSelect(id),
      onChange: (params) => handlers.current.onChangeNode(id, params),
      onToggleCollapse: () => handlers.current.onToggleCollapse(id),
    };
    actionCache.current.set(id, created);
    return created;
  }, []);

  const buildNodes = useCallback(
    (positionOf: (id: string, fallback: PolicyPosition) => PolicyPosition): PolicyFlowNode[] =>
      layout.nodes.map((node) => ({
        ...node,
        position: positionOf(node.id, node.position),
        selected: node.id === selectedId,
        data: {
          ...node.data,
          recognizerLabels,
          locked,
          status: 'idle' as const,
          runtime: POLICY_IDLE_RUNTIME,
          dropTarget: false,
          onSelect: actionsFor(node.id).onSelect,
          onChange: actionsFor(node.id).onChange,
          onToggleCollapse: actionsFor(node.id).onToggleCollapse,
        },
      })),
    [layout.nodes, selectedId, locked, recognizerLabels, actionsFor],
  );

  // 文档/折叠/选中变化：保留已有位置，只给新节点补自动布局位置
  useEffect(() => {
    const stored = loadPolicyPositions(workflowRoot);
    setNodes((current) => {
      const currentPositions = new Map(current.map((node) => [node.id, node.position]));
      return buildNodes((id, fallback) => currentPositions.get(id) ?? stored[id] ?? fallback);
    });
  }, [buildNodes, setNodes, workflowRoot]);

  // 运行态/耗时/拖拽落点：只替换真正变化的节点，不触发重新布局
  useEffect(() => {
    setNodes((current) => {
      const next = syncPolicyFlowNodes(current, (id) => {
        const runtime = policyRuntimeFor(id, statusById, runtimeById);
        return {
          status: runtime.status,
          runtime,
          selected: id === selectedId,
          locked,
          dropTarget: id === dropTargetId,
        };
      });
      return next === current ? current : [...next];
    });
  }, [statusById, runtimeById, selectedId, locked, dropTargetId, setNodes]);

  // 自动排列：清掉记忆，整棵树按布局重排
  const autoToken = useRef(autoLayoutToken);
  useEffect(() => {
    if (autoToken.current === autoLayoutToken) {
      return;
    }
    autoToken.current = autoLayoutToken;
    clearPolicyPositions(workflowRoot);
    setNodes(buildNodes((_id, fallback) => fallback));
    requestAnimationFrame(() => {
      void fitView({ padding: 0.2 });
    });
  }, [autoLayoutToken, buildNodes, fitView, setNodes, workflowRoot]);

  // 根节点切换/首次载入后把整棵树框进视口
  const rootId = doc.root?.id ?? '';
  const fittedRoot = useRef('');
  useEffect(() => {
    if (!rootId || fittedRoot.current === rootId) {
      return;
    }
    fittedRoot.current = rootId;
    requestAnimationFrame(() => {
      void fitView({ padding: 0.2 });
    });
  }, [rootId, fitView]);

  const nodesRef = useRef(nodes);
  useEffect(() => {
    nodesRef.current = nodes;
  }, [nodes]);

  // 位置保存节流：拖动中节流写，松手立即 flush
  const writer = useRef(createPolicyPositionWriter(workflowRoot));
  useEffect(() => {
    writer.current.cancel();
    writer.current = createPolicyPositionWriter(workflowRoot);
    return () => writer.current.cancel();
  }, [workflowRoot]);

  const onNodesChange = useCallback(
    (changes: NodeChange<PolicyFlowNode>[]) => {
      applyChanges(changes);
    },
    [applyChanges],
  );

  /** 鼠标/触摸落点（屏幕坐标）。 */
  const pointerOf = useCallback((event: MouseEvent | TouchEvent): { x: number; y: number } | null => {
    if ('clientX' in event) {
      return { x: event.clientX, y: event.clientY };
    }
    const touch = event.changedTouches?.[0] ?? event.touches?.[0];
    return touch ? { x: touch.clientX, y: touch.clientY } : null;
  }, []);

  /** 松手判定：拖到能收子节点的卡片上=连接；空白/同级=按左右位置排序。 */
  const dropActionAt = useCallback(
    (event: MouseEvent | TouchEvent, draggedId: string) => {
      const pointer = pointerOf(event);
      if (!pointer) {
        return { kind: 'reorder' as const };
      }
      return resolvePolicyDrop(doc, getNodes(), screenToFlowPosition(pointer), draggedId);
    },
    [doc, getNodes, pointerOf, screenToFlowPosition],
  );

  /** 拖动中记位置 + 高亮可连接的卡片（排序不亮卡）。 */
  const onNodeDrag = useCallback(
    (event: MouseEvent | TouchEvent, node: PolicyFlowNode) => {
      const positions = { ...positionsOf(nodesRef.current), [node.id]: { x: node.position.x, y: node.position.y } };
      writer.current.schedule(positions);
      const action = dropActionAt(event, node.id);
      setDropTargetId(
        action.kind === 'reparent' || action.kind === 'wrap' ? action.targetId : null,
      );
    },
    [dropActionAt],
  );

  const onNodeDragStop = useCallback(
    (event: MouseEvent | TouchEvent, node: PolicyFlowNode) => {
      writer.current.flush();
      setDropTargetId(null);
      const action = dropActionAt(event, node.id);
      if (action.kind === 'wrap') {
        handlers.current.onWrapNode(node.id, action.targetId);
        return;
      }
      if (action.kind === 'reparent') {
        handlers.current.onReparentNode(node.id, action.targetId);
        return;
      }
      if (action.kind === 'invalid') {
        handlers.current.onReportError(action.reason);
        return;
      }
      // 按松手后的左右位置重排同级
      const parent = findPolicyParent(doc, node.id);
      if (!parent) {
        return;
      }
      const centers = new Map<string, number>();
      for (const item of getNodes() as PolicyFlowNode[]) {
        centers.set(item.id, item.position.x + (item.measured?.width ?? POLICY_NODE_WIDTH) / 2);
      }
      centers.set(node.id, node.position.x + (node.measured?.width ?? POLICY_NODE_WIDTH) / 2);
      const ordered = [...parent.children]
        .sort((left, right) => (centers.get(left.id) ?? 0) - (centers.get(right.id) ?? 0))
        .map((child) => child.id);
      handlers.current.onReorderChildren(parent.id, ordered);
    },
    [doc, dropActionAt, getNodes],
  );

  /** 左栏节点拖到画布：悬停节点接不了子节点时不亮落点。 */
  const paletteDragTarget = useCallback(
    (event: ReactDragEvent<HTMLDivElement>): string | null => {
      const element = event.target as HTMLElement | null;
      const nodeId = element?.closest?.('[data-policy-node-id]')?.getAttribute('data-policy-node-id') ?? null;
      if (!nodeId) {
        return null;
      }
      const target = findPolicyNode(doc, nodeId);
      if (!target || !canAcceptChild(target.type, target.children.length)) {
        return null;
      }
      return target.id;
    },
    [doc],
  );

  const onPaletteDragOver = useCallback(
    (event: ReactDragEvent<HTMLDivElement>) => {
      if (locked || !readPolicyDragType(event.dataTransfer)) {
        return;
      }
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      setDropTargetId(paletteDragTarget(event));
    },
    [locked, paletteDragTarget],
  );

  const onPaletteDragLeave = useCallback((event: ReactDragEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setDropTargetId(null);
    }
  }, []);

  const onPaletteDrop = useCallback(
    (event: ReactDragEvent<HTMLDivElement>) => {
      if (locked) {
        return;
      }
      const dragType = readPolicyDragType(event.dataTransfer);
      if (!dragType) {
        return;
      }
      event.preventDefault();
      const targetId = paletteDragTarget(event);
      setDropTargetId(null);
      if (targetId) {
        handlers.current.onAddChild(targetId, dragType);
        return;
      }
      // 落在接不了子节点的卡片上：按卡片给原因（叶子 / 已满的修饰节点）
      const element = event.target as HTMLElement | null;
      const hoveredId = element?.closest?.('[data-policy-node-id]')?.getAttribute('data-policy-node-id') ?? null;
      const target = hoveredId ? findPolicyNode(doc, hoveredId) : null;
      if (target) {
        handlers.current.onReportError(`「${policyNodeDisplayLabel(target)}」不能再加子节点`);
      }
    },
    [doc, locked, paletteDragTarget],
  );

  const openMenu = useCallback(
    (event: ReactMouseEvent, node: PolicyFlowNode) => {
      event.preventDefault();
      handlers.current.onSelect(node.id);
      const items = buildPolicyNodeMenu(
        {
          doc,
          nodeId: node.id,
          clipboardAvailable,
          collapsed: collapsedIds.has(node.id),
          locked,
        },
        {
          addChild: (type) => handlers.current.onAddChild(node.id, type),
          copy: () => handlers.current.onCopyNode(node.id),
          paste: () => handlers.current.onPasteNode(node.id),
          toggleCollapse: () => handlers.current.onToggleCollapse(node.id),
          remove: () => handlers.current.onRemoveNode(node.id),
        },
      );
      setMenu(
        items.length > 0
          ? {
              anchor: {
                screen: { x: event.clientX, y: event.clientY },
                title: node.data.title,
              },
              items,
            }
          : null,
      );
    },
    [clipboardAvailable, collapsedIds, doc, locked],
  );

  // 键盘快捷键：Ctrl/Cmd+C 复制子树、Ctrl/Cmd+V 粘贴、Delete 删除选中
  useEffect(() => {
    if (locked) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (isEditableTarget(event.target)) {
        return;
      }
      const command = event.ctrlKey || event.metaKey;
      if (command && event.key.toLowerCase() === 'c') {
        if (selectedId) {
          event.preventDefault();
          handlers.current.onCopyNode(selectedId);
        }
        return;
      }
      if (command && event.key.toLowerCase() === 'v') {
        event.preventDefault();
        handlers.current.onPasteNode(selectedId);
        return;
      }
      if (event.key === 'Delete' && selectedId) {
        event.preventDefault();
        if (selectedId === doc.root?.id) {
          handlers.current.onReportError('根节点不能删除');
          return;
        }
        handlers.current.onRemoveNode(selectedId);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [doc.root?.id, locked, selectedId]);

  return (
    <div
      className="relative h-full min-h-0 bg-canvas"
      data-testid="policy-canvas"
      onContextMenuCapture={(event) => event.preventDefault()}
      onDragOver={onPaletteDragOver}
      onDragLeave={onPaletteDragLeave}
      onDrop={onPaletteDrop}
    >
      <ReactFlow<PolicyFlowNode>
        nodes={nodes}
        edges={layout.edges}
        nodeTypes={nodeTypes}
        fitView
        minZoom={0.2}
        nodesDraggable={!locked}
        nodesConnectable={false}
        nodesFocusable={false}
        edgesFocusable={false}
        proOptions={{ hideAttribution: true }}
        onNodesChange={onNodesChange}
        onNodeClick={(_event, node) => onSelect(node.id)}
        onNodeDrag={locked ? undefined : onNodeDrag}
        onNodeDragStop={locked ? undefined : onNodeDragStop}
        onNodeContextMenu={locked ? undefined : openMenu}
        onPaneContextMenu={(event) => {
          event.preventDefault();
          setMenu(null);
        }}
        onPaneClick={() => onSelect(null)}
        // Delete/Backspace 走 React Flow 自己的键盘删除路径（和工作流画布同一条实现），
        // 再回写策略文档；根节点是整棵树的入口，和流程的启动器一样不允许删。
        deleteKeyCode={locked ? null : ['Delete', 'Backspace']}
        onBeforeDelete={({ nodes: deleted, edges }) =>
          Promise.resolve({
            nodes: deleted.filter((node) => node.id !== doc.root?.id),
            edges,
          })
        }
        onNodesDelete={(deleted) => {
          if (locked) {
            return;
          }
          for (const node of deleted) {
            if (node.id === doc.root?.id) {
              handlers.current.onReportError('根节点不能删除');
              continue;
            }
            handlers.current.onRemoveNode(node.id);
          }
        }}
      >
        <Background variant={BackgroundVariant.Dots} gap={16} size={1} color="#262b36" />
        <Controls showInteractive={false} />
      </ReactFlow>
      <div className="pointer-events-none absolute right-2 top-1.5 rounded-sm bg-panel/70 px-1.5 py-0.5 font-mono text-[10px] text-faint">
        缩放 {zoom.toFixed(2)}
      </div>
      {menu ? (
        <PolicyContextMenu
          anchor={menu.anchor}
          items={menu.items}
          onClose={() => setMenu(null)}
        />
      ) : null}
    </div>
  );
}

export function PolicyCanvas(props: PolicyCanvasProps): ReactNode {
  return (
    <ReactFlowProvider>
      <PolicyCanvasInner {...props} />
    </ReactFlowProvider>
  );
}
