import { useEffect, useRef, useState, type ReactNode } from 'react';

import { GraphPane } from '@/layout/graph-pane/GraphPane';
import {
  WorkflowCaptureOverlay,
  type StaticCaptureMode,
} from '@/layout/graph-pane/WorkflowCaptureOverlay';
import { projectGet, projectSet } from '@/lib/rpc';
import { workflowRootKey } from '@/lib/workflow/workflow-root';
import { redockWorkflowWindow } from '@/lib/window/windows';
import { useDeviceStore } from '@/stores/device.store';
import { useEngineStore } from '@/stores/engine.store';
import { useSessionStore } from '@/stores/session.store';
import { useUiStore } from '@/stores/ui.store';

interface CaptureTarget {
  readonly key: string;
  readonly mode: StaticCaptureMode;
}

/**
 * 独立的工作流文档窗口。
 *
 * 默认只显示编辑器；节点里点「录制」时抓一张当前画面截图，在截图覆盖层上标记，
 * 由本窗口自己的工作流逻辑写入，不依赖其它窗口，也不搬动画面面板。
 */
export function WorkflowWindowPane({
  workflowRoot,
  deviceId,
}: {
  workflowRoot: string;
  deviceId?: string | null;
}): ReactNode {
  const engineStatus = useEngineStore((state) => state.status);
  const [readyRoot, setReadyRoot] = useState('');
  const [error, setError] = useState('');
  const claiming = useRef(false);
  const activeId = useDeviceStore((state) => state.activeId);
  const draft = useUiStore((state) => state.draft);
  const recordMode = useUiStore((state) => state.recordMode);
  const recordKind = useUiStore((state) => state.recordKind);
  const pendingFlowRecStepId = useUiStore((state) => state.pendingFlowRecStepId);
  const pendingFlowRecSlot = useUiStore((state) => state.pendingFlowRecSlot);
  const pendingPolicyRec = useUiStore((state) => state.pendingPolicyRec);
  const pendingClickRegion = useUiStore((state) => state.pendingFlowClickRegionStepId);
  const pendingClickCoord = useUiStore((state) => state.pendingFlowClickCoordStepId);
  const pendingSwipe = useUiStore((state) => state.pendingFlowSwipeStepId);
  const swipeMode = useUiStore((state) => state.pendingFlowSwipeMode);

  const captureDeviceId = deviceId || activeId || '';
  let captureTarget: CaptureTarget | null = null;
  if (pendingClickCoord) {
    captureTarget = { key: `coord:${pendingClickCoord}`, mode: 'click-coord' };
  } else if (pendingClickRegion) {
    captureTarget = { key: `region:${pendingClickRegion}`, mode: 'click-region' };
  } else if (pendingSwipe) {
    captureTarget = { key: `swipe:${pendingSwipe}:${swipeMode}`, mode: 'swipe' };
  } else if (pendingFlowRecStepId) {
    captureTarget = {
      key: `rec:${pendingFlowRecStepId}:${pendingFlowRecSlot?.groupIndex ?? ''}:${pendingFlowRecSlot?.rowIndex ?? ''}:${recordKind}:${recordMode}`,
      mode: recordMode === 'pick' ? 'pick' : 'marquee',
    };
  } else if (pendingPolicyRec) {
    captureTarget = {
      key: `policy:${pendingPolicyRec.nodeId}:${pendingPolicyRec.slot}:${recordKind}:${recordMode}`,
      mode: recordMode === 'pick' ? 'pick' : 'marquee',
    };
  }

  useEffect(() => {
    if (engineStatus !== 'ready' || !workflowRoot) {
      return;
    }
    let cancelled = false;
    claiming.current = true;
    void (async () => {
      try {
        const info = await projectSet(workflowRoot, false);
        if (cancelled) return;
        useUiStore.setState({
          openWorkflowTabs: [info.root],
          startPageOpen: false,
          workflowSplitOpen: false,
        });
        await useSessionStore.getState().syncCurrentWorkflow();
        if (!cancelled) {
          setReadyRoot(info.root);
        }
      } catch (cause) {
        if (!cancelled) {
          setError(cause instanceof Error ? cause.message : String(cause));
        }
      } finally {
        claiming.current = false;
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [engineStatus, workflowRoot]);

  useEffect(() => {
    if (
      engineStatus !== 'ready' ||
      !workflowRoot ||
      workflowRootKey(readyRoot) !== workflowRootKey(workflowRoot)
    ) {
      return;
    }
    const onFocus = (): void => {
      if (claiming.current) return;
      void (async () => {
        try {
          const current = await projectGet();
          if (workflowRootKey(current.root) === workflowRootKey(workflowRoot)) return;
          claiming.current = true;
          await projectSet(workflowRoot, false);
          await useSessionStore.getState().syncCurrentWorkflow();
        } catch {
          /* 窗口重新认领失败不覆盖当前画面，用户下一次聚焦会再试 */
        } finally {
          claiming.current = false;
        }
      })();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [engineStatus, workflowRoot, readyRoot]);

  // 录制表单出现后，在用户填写期间保证引擎当前目录就是本窗口的工作流。
  const draftOpen = Boolean(draft);
  useEffect(() => {
    if (!draftOpen || !workflowRoot) return;
    void (async () => {
      try {
        const current = await projectGet();
        if (workflowRootKey(current.root) !== workflowRootKey(workflowRoot)) {
          await projectSet(workflowRoot, false);
        }
      } catch {
        /* 提交时会再报错 */
      }
    })();
  }, [draftOpen, workflowRoot]);

  // 提交/取消结束后把残留的录制态收掉，避免离开表单还停在录制模式。
  useEffect(() => {
    if (captureTarget || draft || recordMode === 'off') {
      return;
    }
    useUiStore.getState().cancelCaptureTools();
  }, [captureTarget, draft, recordMode]);

  if (error) {
    return (
      <div role="alert" className="flex h-full items-center justify-center bg-canvas p-6 text-body text-failed">
        {error}
      </div>
    );
  }
  if (!readyRoot || workflowRootKey(readyRoot) !== workflowRootKey(workflowRoot)) {
    return <div className="h-full bg-canvas" />;
  }
  const overlayKey = captureTarget?.key ?? (draft ? `draft:${workflowRoot}` : '');
  return (
    <div className="relative flex h-full min-h-0">
      <div className="min-w-0 flex-1">
        <GraphPane
          documentWindow
          onRedock={() => {
            void redockWorkflowWindow(workflowRoot).catch((cause: unknown) => {
              setError(cause instanceof Error ? cause.message : String(cause));
            });
          }}
        />
      </div>
      {(captureTarget || draft) && captureDeviceId ? (
        <WorkflowCaptureOverlay
          key={overlayKey}
          workflowRoot={workflowRoot}
          deviceId={captureDeviceId}
          mode={captureTarget?.mode ?? 'marquee'}
        />
      ) : null}
    </div>
  );
}
