/** Policy authoring and engine-owned runtime controls for the selected workflow. */
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { PolicyCanvas } from '@/features/policy/PolicyCanvas';
import { PolicyBlackboardPanel } from '@/features/policy/PolicyBlackboardPanel';
import { PolicyInspector } from '@/features/policy/PolicyInspector';
import { PolicyPalette } from '@/features/policy/PolicyPalette';
import { PolicyRunLog } from '@/features/policy/PolicyRunLog';
import { PolicyQuickstart } from '@/features/policy/PolicyQuickstart';
import { usePolicyEditor } from '@/features/policy/use-policy-editor';
import { usePolicyRun } from '@/features/policy/use-policy-run';
import { policyNodeIssues } from '@/lib/policy/policy-config';
import { policyLogRows } from '@/lib/policy/policy-log';
import {
  policySnapshotRuntime,
  policySnapshotStatuses,
  runtimesFromEvents,
  statusesFromEvents,
} from '@/lib/policy/policy-runtime';
import { findPolicyNode, listPolicyParentOptions } from '@/lib/policy/policy-model';
import { canAcceptChild, isPristinePolicyRoot, policyNodeDisplayLabel } from '@/lib/policy/policy-meta';
import { useErrorToast } from '@/lib/use-error-toast';
import { GhostButton, PanelShell } from '@/layout/shell/PanelShell';
import { useWorkflowExecution } from '@/layout/run/useWorkflowExecution';
import { useWorkflowToolbarActions } from '@/layout/run/useWorkflowToolbarActions';
import { useDeviceStore } from '@/stores/device.store';
import type { WorkflowExecution, WorkflowToolbarAction } from '@/stores/execution.store';
import { useEventStore } from '@/stores/event.store';
import { graphForDevice, useGraphStore } from '@/stores/graph.store';
import { useSessionStore } from '@/stores/session.store';
import { useUiStore } from '@/stores/ui.store';

function PolicyPanelBody({ embedded = false }: { embedded?: boolean }): ReactNode {
  const workflowRoot = useSessionStore((state) => state.currentWorkflow?.root ?? '');
  const editor = usePolicyEditor(workflowRoot);
  useEffect(() => {
    if (editor.workflowType && editor.workflowType !== 'policy') {
      void useSessionStore.getState().refreshCurrentWorkflow();
    }
  }, [editor.workflowType]);
  const deviceId = useDeviceStore((state) => state.activeId);
  const recognizers = useGraphStore((state) => graphForDevice(state, deviceId ?? '')?.recognizers);
  const recognizerLabels = useMemo(() => (recognizers ?? []).map((item) => item.label), [recognizers]);
  const events = useEventStore((state) => (deviceId ? state.events[deviceId] : undefined));
  const run = usePolicyRun(deviceId, workflowRoot);
  const [starting, setStarting] = useState(false);
  const [autoLayoutToken, setAutoLayoutToken] = useState(0);
  const startGuard = useRef(false);
  const target = useRef('');
  const policyRec = useUiStore((state) => state.policyRecResult);
  useEffect(() => {
    target.current = JSON.stringify([deviceId, workflowRoot]);
    return () => {
      target.current = '';
    };
  }, [deviceId, workflowRoot]);
  // 策略节点里录完识别器：把 label 回填到对应节点的条件槽/动作目标
  useEffect(() => {
    if (!policyRec) {
      return;
    }
    const consumed = useUiStore.getState().consumePolicyRecResult();
    if (consumed) {
      editor.applyRecordedRecognizer(consumed.nodeId, consumed.slot, consumed.label);
    }
  }, [policyRec, editor]);
  const busy = editor.loadState !== 'ready';
  const locked = busy || starting || run.pending || run.running;
  const statusById = useMemo(
    () =>
      run.sameWorkflow && run.running
        ? {
            ...policySnapshotStatuses(run.state?.nodes),
            ...statusesFromEvents(editor.doc, events ?? [], run.state?.runId ?? undefined, workflowRoot),
          }
        : {},
    [editor.doc, events, run.sameWorkflow, run.running, run.state, workflowRoot],
  );
  const runtimeById = useMemo(
    () =>
      run.sameWorkflow && run.running
        ? {
            ...policySnapshotRuntime(run.state?.nodes),
            ...runtimesFromEvents(editor.doc, events ?? [], run.state?.runId ?? undefined, workflowRoot),
          }
        : {},
    [editor.doc, events, run.sameWorkflow, run.running, run.state, workflowRoot],
  );
  const selectedIssues = useMemo(
    () => policyNodeIssues(editor.doc, editor.selectedId),
    [editor.doc, editor.selectedId],
  );
  const selectedRuntime = editor.selectedId ? runtimeById[editor.selectedId] : undefined;
  const error = editor.error ?? run.error;
  useErrorToast(error);
  const logRows = useMemo(
    () =>
      policyLogRows(editor.doc, events ?? [], {
        runId: run.sameWorkflow ? (run.state?.runId ?? undefined) : undefined,
        workflowRoot,
      }),
    [editor.doc, events, run.sameWorkflow, run.state?.runId, workflowRoot],
  );
  const parentOptions = editor.selectedId ? listPolicyParentOptions(editor.doc, editor.selectedId) : [];
  // 选中叶子 / 已满的修饰节点时，左栏所有节点都加不进去：直接置灰 + 给出原因，不让点了再报错
  const addBlockedReason = useMemo(() => {
    if (!editor.doc.root) {
      return null;
    }
    const targetNode =
      (editor.selectedId ? findPolicyNode(editor.doc, editor.selectedId) : null) ?? editor.doc.root;
    if (canAcceptChild(targetNode.type, targetNode.children.length)) {
      return null;
    }
    return `「${policyNodeDisplayLabel(targetNode)}」不能再加子节点`;
  }, [editor.doc, editor.selectedId]);

  const start = useCallback(async (): Promise<void> => {
    if (startGuard.current || locked || !run.ready) return;
    startGuard.current = true;
    setStarting(true);
    const identity = target.current;
    try {
      // Always save first; invalid/failed persistence must never run an older tree.
      if ((await editor.save()) && target.current === identity) await run.start();
    } finally {
      startGuard.current = false;
      setStarting(false);
    }
  }, [editor, locked, run]);

  /**
   * 「怎么执行」注册给顶部工具条 —— 和流程类型用同一套 ▶ / ■ 按钮；
   * 面板里不再放「运行策略 / 停止策略」文字按钮（同一件事只留一个入口）。
   */
  const deviceName = useDeviceStore(
    (state) => state.devices.find((device) => device.id === state.activeId)?.name ?? null,
  );
  const execution = useMemo<WorkflowExecution>(
    () => ({
      label: '策略',
      running: run.running,
      pending: run.pending,
      deviceName,
      startBlockedReason: !editor.doc.root
        ? '策略树是空的，先加节点'
        : !deviceId
          ? '未连接设备'
          : !run.ready
            ? '正在读取运行状态'
            : locked
              ? '正在保存/运行中'
              : null,
      stopBlockedReason: run.pending
        ? '正在停止…'
        : !run.sameWorkflow
          ? '当前工作流不是正在运行的那份'
          : null,
      start: () => void start(),
      stop: () => void run.stop(),
    }),
    [deviceId, deviceName, editor.doc.root, locked, run, start],
  );
  useWorkflowExecution('policy', execution);

  /**
   * 文档级动作也注册给顶部工具条（和流程的「自动排版」同一位置、同一套图标按钮）；
   * 面板里不再有一条「策略树 | 自动排列」的独立动作行。
   */
  const toolbarActions = useMemo<readonly WorkflowToolbarAction[]>(
    () => [
      {
        id: 'auto-layout',
        title: '自动排列（按树形重新摆节点）',
        icon: 'auto-layout',
        disabledReason: locked ? '运行中不能改布局' : !editor.doc.root ? '策略树是空的，先加节点' : null,
        run: () => setAutoLayoutToken((token) => token + 1),
      },
    ],
    [editor.doc.root, locked],
  );
  useWorkflowToolbarActions('policy', toolbarActions);

  const actions = (
    <GhostButton
      onClick={() => setAutoLayoutToken((token) => token + 1)}
      disabled={locked || !editor.doc.root}
      title="按树形自动重新排列节点"
    >
      自动排列
    </GhostButton>
  );

  const blackboard = run.sameWorkflow ? run.state?.blackboard : undefined;
  const showRightPanel =
    Boolean(editor.selectedNode) ||
    Boolean(blackboard && Object.keys(blackboard).length > 0) ||
    (run.sameWorkflow && run.running);

  const content = (
    <div className="flex h-full min-h-0 flex-col">
      {!editor.doc.root || isPristinePolicyRoot(editor.doc.root) ? (
        <PolicyQuickstart onSelect={editor.applyTemplate} disabled={locked} />
      ) : null}
      <div className="flex min-h-0 flex-1">
        <PolicyPalette onAdd={editor.addNode} disabled={locked} blockedReason={addBlockedReason} />
        <div className="relative min-w-0 flex-1">
          <PolicyCanvas
            doc={editor.doc}
            selectedId={editor.selectedId}
            statusById={statusById}
            runtimeById={runtimeById}
            collapsedIds={editor.collapsedIds}
            recognizerLabels={recognizerLabels}
            workflowRoot={workflowRoot}
            locked={locked}
            autoLayoutToken={autoLayoutToken}
            clipboardAvailable={editor.clipboard !== null}
            onSelect={editor.select}
            // 画布节点卡传的是「整份 params」，编辑器 patch 需要 `{ params }` 包裹（漏了会让卡片内编辑静默无效）
            onChangeNode={(id, params) => editor.updateNodeById(id, { params })}
            onToggleCollapse={editor.toggleCollapsed}
            onAddChild={editor.addChildNode}
            onCopyNode={editor.copyNode}
            onPasteNode={editor.pasteInto}
            onRemoveNode={editor.removeNode}
            onReparentNode={editor.reparentNode}
            onReorderChildren={editor.reorderChildren}
            onWrapNode={editor.wrapNode}
            onReportError={editor.reportError}
          />
        </div>
        {showRightPanel ? (
        <div className="flex w-64 shrink-0 flex-col border-l border-line">
          {editor.selectedNode ? (
            <fieldset
              disabled={locked}
              className="m-0 flex min-h-0 flex-1 flex-col border-0 p-0 disabled:opacity-60"
            >
              <div className="min-h-0 flex-1 overflow-hidden">
                <PolicyInspector
                  node={editor.selectedNode}
                  status={editor.selectedId ? (statusById[editor.selectedId] ?? 'idle') : 'idle'}
                  runtime={selectedRuntime}
                  issues={selectedIssues}
                  recognizerLabels={recognizerLabels}
                  onChange={editor.updateNode}
                  onRemove={editor.removeSelected}
                  removeBlockedReason={
                    editor.selectedId === editor.doc.root?.id ? '根节点不能删除' : undefined
                  }
                  onResetParams={() => {
                    if (editor.selectedId) {
                      editor.resetNodeParams(editor.selectedId);
                    }
                  }}
                  parentOptions={parentOptions}
                  onReparent={editor.reparentSelected}
                  workflowRoot={workflowRoot}
                />
              </div>
            </fieldset>
          ) : (
            <div className="flex-1" />
          )}
          <PolicyBlackboardPanel blackboard={blackboard} />
        </div>
        ) : null}
      </div>
      <PolicyRunLog rows={logRows} running={run.sameWorkflow && run.running} />
    </div>
  );
  return embedded ? (
    content
  ) : (
    <PanelShell title="策略" actions={actions}>
      {content}
    </PanelShell>
  );
}

export function PolicyPanel({ embedded = false }: { embedded?: boolean } = {}): ReactNode {
  const workflowRoot = useSessionStore((state) => state.currentWorkflow?.root ?? '');
  return <PolicyPanelBody key={`${workflowRoot}:${embedded ? 'embedded' : 'drawer'}`} embedded={embedded} />;
}
