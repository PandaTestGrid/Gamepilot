/**
 * 引擎通知分发（`session.init()` 的实现）：帧、事件、设备连接态、项目切换、OCR/YOLO 进度。
 *
 * 这里是"引擎 → 界面"的唯一入口。它不 import `session.store.ts`，而是由 store 在
 * 创建时把 `set/get` 传进来（`createSessionInit(set, get)`），避免拆文件后出现新的模块环。
 */
import { loopProgressMapFromExtra, type LoopProgress } from '@/lib/flow/flow-loop-progress';
import {
  devLog,
  onEngineMessage,
  subscribeEngineEvents,
  type DeviceNotificationPayload,
  type EngineEventPayload,
  type FramePayload,
  type OcrRecognizeResult,
  type OcrStatusPayload,
  type ProjectInfo,
  type YoloProgressPayload,
} from '@/lib/rpc';
import { setPositionScope } from '@/lib/flow/node-positions';
import { workflowRootKey, withWorkflowRoot } from '@/lib/workflow/workflow-root';
import { setActiveWorkflowRoot } from '@/lib/workflow/workflow-active-root';
import { readPaneQuery } from '@/lib/window/windows';
import { connectedDevices, useDeviceStore } from '@/stores/device.store';
import { useEventStore } from '@/stores/event.store';
import { toGraphData } from '@/lib/flow/graph-adapter';
import { subscribeRecognizersChanged } from '@/lib/recognizer/recognizer-sync';
import { graphGet } from '@/lib/rpc/graph';
import { invalidateYoloExamples } from '@/lib/recognizer/yolo-example-revision';
import { WORKFLOW_SCOPE, useGraphStore } from '@/stores/graph.store';
import { useLogStore } from '@/stores/log.store';
import { useOcrStore } from '@/stores/ocr.store';
import { clearTemplateCache } from '@/stores/template.store';
import { useUiStore } from '@/stores/ui.store';
import { useYoloStore } from '@/stores/yolo.store';

import { applyWorkflowGraph } from './graph-sync';
import { installPendingEventHandlers, clearPendingEventHandlers } from './event-buffer';
import {
  acceptRunRevision,
  applyRunRoots,
  clearRunStateForDevice,
  forgetRunRevision,
  refreshRunStatus,
  reviseRunState,
  runCommand,
  runCommandKeys,
  setRunCommand,
} from './run-control';
import { applyStreamPolicy, forgetDeviceTransport, pullFrame } from './transport';
import type { FrameState, SessionGet, SessionSet } from './types';

export function createSessionInit(set: SessionSet, get: SessionGet): () => Promise<() => void> {
  return async () => {
    let pendingEvents: EngineEventPayload[] = [];
    let eventTimer: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;
    const discardEvents = (): void => {
      if (eventTimer !== undefined) clearTimeout(eventTimer);
      eventTimer = undefined;
      pendingEvents = [];
    };
    const applyEvents = (events: readonly EngineEventPayload[]): void => {
      if (disposed || events.length === 0) return;
      useEventStore.getState().appendEngineEvents(events);
      const currentRoot = get().currentWorkflow?.root ?? '';
      const latestLoops = new Map<string, Record<string, LoopProgress>>();
      const latestNodes = new Map<string, string>();
      for (const event of events) {
        if (event.workflowRoot && workflowRootKey(event.workflowRoot) !== workflowRootKey(currentRoot))
          continue;
        const loops = loopProgressMapFromExtra(event.extra);
        if (event.type === 'flow_finished') latestLoops.set(event.deviceId, {});
        else if (loops !== null) latestLoops.set(event.deviceId, loops);
        if (event.type === 'breakpoint_hit') {
          set((current) => ({ paused: { ...current.paused, [event.deviceId]: event.node ?? null } }));
        } else if (
          event.type === 'step_started' ||
          event.type === 'flow_started' ||
          event.type === 'flow_finished'
        ) {
          set((current) =>
            current.paused[event.deviceId]
              ? { paused: { ...current.paused, [event.deviceId]: null } }
              : current,
          );
        }
        if (
          event.node &&
          ['flow_started', 'step_started', 'step_skipped', 'breakpoint_hit'].includes(event.type)
        ) {
          latestNodes.set(event.deviceId, event.node);
        }
      }
      if (latestLoops.size > 0)
        set((current) => {
          let next = current.loopProgress;
          for (const [deviceId, loops] of latestLoops) {
            const previous = current.loopProgress[deviceId] ?? {};
            const keys = Object.keys(loops);
            if (
              keys.length === Object.keys(previous).length &&
              keys.every(
                (key) =>
                  previous[key]?.current === loops[key]?.current &&
                  previous[key]?.total === loops[key]?.total,
              )
            )
              continue;
            const reused = Object.fromEntries(
              Object.entries(loops).map(([key, progress]) => [
                key,
                previous[key]?.current === progress.current && previous[key]?.total === progress.total
                  ? previous[key]
                  : progress,
              ]),
            );
            next = { ...next, [deviceId]: reused };
          }
          return next === current.loopProgress ? current : { loopProgress: next };
        });
      for (const [deviceId, node] of latestNodes) {
        const previous = get().frames[deviceId];
        useGraphStore.getState().updateLive(deviceId, {
          node,
          pending: previous?.pending ?? null,
          activeStepIds: previous?.activeStepIds,
          detections: previous?.detections ?? [],
        });
      }
    };
    const flushEvents = (): void => {
      const batch = pendingEvents;
      discardEvents();
      applyEvents(batch);
    };
    installPendingEventHandlers({ discard: discardEvents, flush: flushEvents });
    const receiveEvents = (events: readonly EngineEventPayload[], transportBatch: boolean): void => {
      if (disposed) return;
      for (const event of events) {
        const critical =
          event.type === 'breakpoint_hit' ||
          event.type === 'flow_finished' ||
          event.type === 'flow_started' ||
          event.type === 'error' ||
          event.type.includes('failed');
        if (critical) {
          flushEvents();
          applyEvents([event]);
        } else {
          pendingEvents.push(event);
          if (
            event.type === 'step_started' &&
            get().paused[event.deviceId] &&
            (!event.workflowRoot ||
              workflowRootKey(event.workflowRoot) === workflowRootKey(get().currentWorkflow?.root ?? ''))
          ) {
            set((current) => ({ paused: { ...current.paused, [event.deviceId]: null } }));
          }
          if (eventTimer === undefined) eventTimer = setTimeout(flushEvents, 50);
        }
      }
      if (transportBatch) flushEvents();
    };
    devLog('session: 开始订阅 engine://event');
    let seen = 0;
    const unlisten = await onEngineMessage((method, params) => {
      seen += 1;
      if (seen <= 3) {
        devLog(`session: 收到通知 #${seen} ${method}`);
      }
      if (method === 'engine.frame') {
        const frame = params as unknown as FramePayload;
        // 运行快照不依赖图像字节，重载错过 run.started 后也能恢复停止入口。
        if (Array.isArray(frame.runningWorkflowRoots))
          applyRunRoots(frame.deviceId, frame.runningWorkflowRoots, frame.runRevision);
        // 有两处订阅（引擎状态 + 会话），同一条通知会进来两次：索引没变就直接跳过
        if (get().frames[frame.deviceId]?.index === frame.index) {
          return;
        }
        if (frame.index % 60 === 1) {
          devLog(`frame #${frame.index} ${String(frame.deviceId)} capture=${String(frame.captureMs)}ms`);
        }
        const previous = get().frames[frame.deviceId];
        const state: FrameState = {
          // 画面优先用轮询拉到的 blob；事件里的 base64 只是老引擎的兜底
          imageUrl: previous?.imageUrl?.startsWith('blob:')
            ? previous.imageUrl
            : frame.jpeg
              ? `data:image/jpeg;base64,${frame.jpeg}`
              : (previous?.imageUrl ?? ''),
          index: frame.index,
          resolution: frame.resolution,
          node: frame.node,
          pending: frame.pending,
          activeStepIds: frame.activeStepIds,
          tick: frame.tick,
          fps: frame.fps,
          captureMs: frame.captureMs,
          detections: frame.detections,
          ts: frame.ts,
        };
        set((current) => ({ frames: { ...current.frames, [frame.deviceId]: state } }));
        // 帧事件一到就抓字节：Rust 只缓存最新一帧，早拉早显示。
        // 只靠定时器等于给每一帧白加最多"一个轮询间隔"的延迟（原来是 100ms）。
        void pullFrame(frame.deviceId);
        // 每帧同步识别分数 + 节点高亮（引擎是唯一真源）
        useGraphStore.getState().updateLive(frame.deviceId, {
          node: frame.node,
          pending: frame.pending,
          activeStepIds: frame.activeStepIds,
          detections: frame.detections,
        });
        return;
      }

      if (method === 'engine.events') {
        if (Array.isArray(params.events)) receiveEvents(params.events as EngineEventPayload[], true);
        return;
      }
      if (method === 'engine.event') {
        receiveEvents([params as unknown as EngineEventPayload], false);
        return;
      }
      if (
        method === 'run.started' ||
        method === 'run.stopped' ||
        method === 'device.disconnected' ||
        method === 'device.failed'
      )
        flushEvents();
      if (method === 'run.started' || method === 'run.stopped') {
        const id = String(params.deviceId);
        if (!acceptRunRevision(id, params.runRevision)) return;
        reviseRunState(id);
        const isRunning = method === 'run.started';
        const fromEngine = typeof params.workflowRoot === 'string' ? params.workflowRoot : '';
        const eventRoot = fromEngine || get().currentWorkflow?.root || '';
        const command = runCommand(id, eventRoot);
        if (!isRunning) {
          // 自然结束也会抢在 start 回包之前。无 root 的通知表示整台设备停止。
          const roots = fromEngine ? [eventRoot] : [...runCommandKeys(id), eventRoot];
          for (const root of roots) {
            if (runCommand(id, root)?.kind !== 'stop') setRunCommand(id, root, { kind: 'stopped' });
          }
        }
        set((current) => {
          const root = fromEngine || current.currentWorkflow?.root || '';
          const nextRoots =
            !isRunning && !fromEngine
              ? []
              : withWorkflowRoot(current.runningWorkflowRoots[id], root, isRunning);
          const stillRunning = isRunning || nextRoots.length > 0;
          return {
            running: { ...current.running, [id]: stillRunning },
            runningStartStep:
              isRunning && command?.kind === 'start'
                ? { ...current.runningStartStep, [id]: command.stepId ?? null }
                : stillRunning
                  ? current.runningStartStep
                  : { ...current.runningStartStep, [id]: null },
            runningWorkflowRoots: { ...current.runningWorkflowRoots, [id]: nextRoots },
            // 开跑/停跑都不是暂停态
            paused: current.paused[id] ? { ...current.paused, [id]: null } : current.paused,
            loopProgress:
              isRunning || stillRunning ? current.loopProgress : { ...current.loopProgress, [id]: {} },
          };
        });
        return;
      }

      if (method === 'run.resumed') {
        // 引擎已经继续了：本地暂停态要立刻清，别等下一步的 step_started
        const id = String(params.deviceId);
        set((current) => (current.paused[id] ? { paused: { ...current.paused, [id]: null } } : current));
        return;
      }

      if (method === 'device.list.changed') {
        void useDeviceStore.getState().scan(true);
        return;
      }

      if (method === 'device.connecting') {
        const payload = params as unknown as DeviceNotificationPayload;
        set((current) => ({
          connectingPhase: { ...current.connectingPhase, [payload.deviceId]: payload.phase ?? '' },
        }));
        return;
      }

      if (method === 'engine.log') {
        // 引擎结构化日志 → 底部抽屉的「日志」Tab（stderr 那条路照旧）
        useLogStore.getState().appendEngine(params);
        return;
      }

      if (method === 'ocr.progress') {
        useOcrStore.getState().applyProgress(params as unknown as OcrStatusPayload);
        return;
      }

      if (method === 'yolo.progress') {
        useYoloStore.getState().applyProgress(params as unknown as YoloProgressPayload);
        return;
      }

      if (method === 'ocr.result') {
        useOcrStore.getState().applyRecognizeResult(params as unknown as OcrRecognizeResult);
        return;
      }

      if (method === 'project.changed') {
        const info = params as unknown as ProjectInfo;
        // 主窗口 / 独立工作流窗口各自拥有一份文档；其它窗口切工作流时
        // 引擎广播的 project.changed 不能把本窗口的画布顶掉。
        const pane = readPaneQuery().pane;
        if (pane === null || pane === 'workflow') {
          devLog(`忽略其它窗口的工作流切换: ${info.root}`);
          return;
        }
        setPositionScope(info.root);
        setActiveWorkflowRoot(info.root);
        clearTemplateCache();
        if (!info.root) {
          useGraphStore.getState().clearWorkflowGraph();
        }
        set({ currentWorkflow: info });
        devLog(`当前工作流已切换: ${info.root}`);
        return;
      }

      if (method === 'device.connected') {
        const payload = params as unknown as DeviceNotificationPayload;
        forgetRunRevision(payload.deviceId);
        reviseRunState(payload.deviceId);
        useEventStore.getState().clearDevice(payload.deviceId);
        set((current) => ({
          ready: { ...current.ready, [payload.deviceId]: true },
          connectingPhase: { ...current.connectingPhase, [payload.deviceId]: '' },
          links: payload.channel
            ? {
                ...current.links,
                [payload.deviceId]: {
                  channel: payload.channel,
                  note: payload.linkNote ?? '',
                  ...(payload.capturePaused ? { capturePaused: true } : {}),
                },
              }
            : current.links,
        }));
        if (payload.resolution) {
          useDeviceStore
            .getState()
            .markConnectedWith(
              payload.deviceId,
              payload.resolution,
              payload.uri,
              payload.name,
              payload.kind,
              payload.capabilities,
            );
        }
        if (payload.graph) {
          applyWorkflowGraph(payload.deviceId, payload.graph, get().frames[payload.deviceId], {
            applyStructure: false,
          });
        }
        applyStreamPolicy(payload.deviceId, 10);
        useEventStore.getState().append(payload.deviceId, 'device_reconnected', {
          message:
            `已连接 ${payload.uri ?? ''} ${payload.resolution ? payload.resolution.join('×') : ''}`.trim(),
        });
        return;
      }

      if (method === 'device.disconnected') {
        const payload = params as unknown as DeviceNotificationPayload;
        clearRunStateForDevice(payload.deviceId);
        forgetDeviceTransport(payload.deviceId);
        useDeviceStore.getState().disconnect(payload.deviceId);
        set((current) => ({ ready: { ...current.ready, [payload.deviceId]: false } }));
        useEventStore.getState().append(payload.deviceId, 'device_lost', { message: '已断开' });
        return;
      }

      if (method === 'device.capture.paused') {
        const id = String(params.deviceId);
        if (!get().ready[id]) return; // 初次绑定的暂停状态随 device.connected / connect 响应送到。
        set((current) => ({
          links: {
            ...current.links,
            [id]: { ...(current.links[id] ?? { channel: 'win32', note: '' }), capturePaused: true },
          },
        }));
        return;
      }

      if (method === 'device.failed') {
        const payload = params as unknown as DeviceNotificationPayload;
        forgetRunRevision(payload.deviceId);
        reviseRunState(payload.deviceId);
        const message = payload.error ?? '连接失败';
        const previous = useDeviceStore.getState().devices.find((device) => device.id === payload.deviceId);
        if (payload.channel) {
          set((current) => ({
            links: {
              ...current.links,
              [payload.deviceId]: { channel: payload.channel!, note: payload.linkNote ?? '' },
            },
          }));
        }
        if (previous?.status !== 'failed' || previous.error !== message) {
          useDeviceStore.getState().failConnect(payload.deviceId, message);
          useEventStore.getState().append(payload.deviceId, 'error', { message });
          set({ error: message });
        }
        return;
      }

      if (method === 'device.recovered') {
        const payload = params as unknown as DeviceNotificationPayload;
        if (!get().ready[payload.deviceId]) return;
        const previous = useDeviceStore.getState().devices.find((device) => device.id === payload.deviceId);
        useDeviceStore.getState().markConnected(payload.deviceId);
        set((current) => ({
          error: current.error === previous?.error ? null : current.error,
          links: payload.channel
            ? {
                ...current.links,
                [payload.deviceId]: { channel: payload.channel, note: payload.linkNote ?? '' },
              }
            : current.links,
        }));
        useEventStore.getState().append(payload.deviceId, 'device_reconnected', { message: '画面已恢复' });
      }
    });
    // 别的窗口（独立 AI 识别窗口）保存了识别器：重新拉项目 graph，内容浏览器立刻出现新素材。
    const stopRecognizerSync = subscribeRecognizersChanged(() => {
      if (disposed) return;
      void graphGet()
        .then((raw) => {
          if (disposed) return;
          invalidateYoloExamples();
          clearTemplateCache();
          useGraphStore.getState().setGraph(WORKFLOW_SCOPE, toGraphData(WORKFLOW_SCOPE, raw), raw, {
            preferLocalFlowIfLonger: true,
          });
          // 刚保存的识别器这一帧还没命中，停在「命中」筛选会看不到它
          if (useUiStore.getState().materialFilter === 'hit') useUiStore.getState().setMaterialFilter('all');
        })
        .catch((error: unknown) => {
          devLog(`同步识别器失败: ${error instanceof Error ? error.message : String(error)}`);
        });
    });
    void subscribeEngineEvents().catch((error: unknown) => {
      devLog(`批量事件订阅不可用，继续兼容单事件: ${error instanceof Error ? error.message : String(error)}`);
    });
    // HMR/新窗口重新订阅时，旧 runner 不会重发 run.started。
    const known = new Set([
      ...Object.keys(get().ready).filter((id) => get().ready[id]),
      ...connectedDevices(useDeviceStore.getState().devices).map((device) => device.id),
    ]);
    for (const id of known) void refreshRunStatus(id);
    return () => {
      disposed = true;
      stopRecognizerSync();
      discardEvents();
      clearPendingEventHandlers({ discard: discardEvents, flush: flushEvents });
      unlisten();
    };
  };
}
