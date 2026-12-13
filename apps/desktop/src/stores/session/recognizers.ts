/**
 * 识别器 CRUD：录制模板/OCR、AI 识别器增改、启停/阈值/搜索范围、改名/删除。
 *
 * 与 store 的关系同 `run-control.ts`：不 import session.store，由 store 以
 * `action(set, get, ...args)` 调进来，公开 API 不变。
 */
import { CLICK_BY_RECOGNIZER } from '@/lib/flow/flow-click-params';
import { condGroupsFromParams, condParamsFromGroups } from '@/lib/flow/flow-cond-params';
import { announceRecognizersChanged } from '@/lib/recognizer/recognizer-sync';
import { uniqueRecordingLabel } from '@/lib/recognizer/recording-label';
import { invalidateYoloExamples } from '@/lib/recognizer/yolo-example-revision';
import { isUnknownMethodError, staleEngineHint } from '@/lib/engine/engine-methods';
import {
  addYoloExample as addYoloExampleRpc,
  createRecognizer as createRecognizerRpc,
  devLog,
  recordOcr as recordOcrRpc,
  recordTemplate as recordTemplateRpc,
  removeRecognizer as removeRecognizerRpc,
  renameRecognizer as renameRecognizerRpc,
  setRecognizerEnabled as setRecognizerEnabledRpc,
  setRecognizerSearch as setRecognizerSearchRpc,
  setRecognizerThreshold,
  updateYoloRecognizer as updateYoloRecognizerRpc,
} from '@/lib/rpc';
import { workflowRootKey } from '@/lib/workflow/workflow-root';
import { useEventStore } from '@/stores/event.store';
import { WORKFLOW_SCOPE, useGraphStore } from '@/stores/graph.store';
import { clearTemplateCache } from '@/stores/template.store';
import { useUiStore } from '@/stores/ui.store';
import type { RecordDraft } from '@/types';

import { applyWorkflowGraph, renamedFrameDetections } from './graph-sync';
import { withDeviceSession } from './transport';
import type { SessionGet, SessionSet } from './types';

const recognizerEnabledCommands = new Map<string, object>();

export async function recordAction(
  set: SessionSet,
  get: SessionGet,
  deviceId: string,
  draft: RecordDraft,
): Promise<void> {
  try {
    const ui = useUiStore.getState();
    const pendingFlowStepForRecord = ui.pendingFlowRecStepId;
    // 从某个流程节点点「录制」是在该节点创建新的截图，不应悄悄覆盖
    // 同一识别器被其它节点引用的素材。用户若仍填了旧名称，自动给这次录制
    // 一个唯一名称，稍后只把当前节点回填到新识别器。
    const labels = (useGraphStore.getState().graphs[WORKFLOW_SCOPE]?.recognizers ?? []).map((item) => item.label);
    const label = pendingFlowStepForRecord
      ? uniqueRecordingLabel(draft.label, labels)
      : draft.label;
    // OCR 识别器是另一种录制：框一块区域 + 填要认的字（不裁模板图）
    const isOcr = draft.kind === 'ocr';
    const shared = {
      deviceId,
      rect: draft.rect,
      label,
      nodeId: draft.targetMode === 'new' ? draft.newNodeId : (draft.targetNodeId ?? undefined),
      nodeName: draft.targetMode === 'new' ? draft.newNodeName : undefined,
      // 「新建界面」的 id 交给引擎分配：界面上那个 `node_${sequence}` 是本地序号，
      // 应用一重启就从 1 重新数 → 必然撞上上次会话建的界面，录着录着把老界面"换了脸"。
      allocateNodeId: draft.targetMode === 'new',
      asEnter: draft.asEnter,
      asActionTarget: draft.asActionTarget,
      search: draft.search,
    };
    const result = await withDeviceSession(deviceId, () =>
      isOcr
        ? recordOcrRpc({
            ...shared,
            text: (draft.text ?? '').trim(),
            mode: draft.ocrMode ?? 'contains',
            threshold: draft.threshold,
          })
        : recordTemplateRpc({ ...shared, threshold: draft.threshold }),
    );
    // 重新录同一张模板时是同名同路径、内容变了：必须清缓存，否则界面还在显示旧截图
    clearTemplateCache([result.label]);
    applyWorkflowGraph(deviceId, result.graph, get().frames[deviceId], { applyStructure: true });
    const pendingPolicyRec = useUiStore.getState().pendingPolicyRec;
    const pendingFlowStep = ui.pendingFlowRecStepId;
    const pendingFlowSlot = ui.pendingFlowRecSlot;
    if (pendingPolicyRec) {
      // 策略节点内录制：不写工作流步骤，把结果交给策略面板回填（模板/OCR 都只取 label）
      useUiStore.setState({
        policyRecResult: {
          nodeId: pendingPolicyRec.nodeId,
          slot: pendingPolicyRec.slot,
          label: result.label,
        },
      });
      ui.clearPendingPolicyRec();
    } else if (pendingFlowStep) {
      const steps = useGraphStore.getState().graphs[WORKFLOW_SCOPE]?.flow?.steps ?? [];
      const targetStep = steps.find((step) => step.id === pendingFlowStep);
      if (targetStep) {
        if (targetStep.type === 'cond') {
          const currentParams = targetStep.params ?? {};
          const groups = condGroupsFromParams(currentParams).map((group) => ({
            all: [...group.all],
          }));
          const gIdx = pendingFlowSlot?.groupIndex ?? 0;
          const rIdx = pendingFlowSlot?.rowIndex ?? 0;
          while (groups.length <= gIdx) {
            groups.push({ all: [''] });
          }
          const group = groups[gIdx]!;
          while (group.all.length <= rIdx) {
            group.all.push('');
          }
          group.all[rIdx] = result.label;
          await useGraphStore.getState().updateFlowStep(pendingFlowStep, {
            params: { ...currentParams, ...condParamsFromGroups(groups) },
          });
        } else {
          await useGraphStore.getState().updateFlowStep(pendingFlowStep, {
            params: { ...(targetStep.params ?? {}), by: CLICK_BY_RECOGNIZER, rec: result.label },
          });
        }
        useGraphStore.getState().selectNode(pendingFlowStep);
      }
      useUiStore.getState().clearPendingFlowRecStep();
    } else if (result.nodeId) {
      // 新建界面时 id 是引擎分配的：录完就把它选中，用户能立刻在画布/详情里看到"录到哪个界面上了"
      useGraphStore.getState().selectNode(result.nodeId);
    }
    useEventStore.getState().append(deviceId, 'recognizer_added', {
      message:
        `+${result.label} (${result.mode}${result.search === 'full' ? '·全屏' : ''})` +
        (result.template ? ` → ${result.template}` : ''),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    set({ error: message });
    useEventStore.getState().append(deviceId, 'error', { message: `录制失败: ${message}` });
  }
}

export async function updateYoloRecognizerAction(
  set: SessionSet,
  get: SessionGet,
  deviceId: string,
  label: string,
  spec: Readonly<Record<string, unknown>>,
  newLabel?: string,
): Promise<boolean> {
  const root = get().currentWorkflow?.root ?? '';
  try {
    const result = await withDeviceSession(deviceId, () =>
      updateYoloRecognizerRpc(deviceId, label, spec, newLabel),
    );
    if (workflowRootKey(get().currentWorkflow?.root ?? '') !== workflowRootKey(root)) return true;
    const finalLabel = result.label ?? newLabel ?? label;
    invalidateYoloExamples(label);
    for (const target of result.labels ?? [finalLabel]) invalidateYoloExamples(target);
    clearTemplateCache([label, finalLabel]);
    if (finalLabel !== label)
      set((current) => ({ frames: renamedFrameDetections(current.frames, label, finalLabel) }));
    applyWorkflowGraph(deviceId, result.graph, get().frames[deviceId], {
      applyStructure: true,
      ...(finalLabel !== label ? { renamedRecognizer: { from: label, to: finalLabel } } : {}),
    });
    useEventStore.getState().append(deviceId, 'recognizer_added', {
      message: result.labels
        ? `已保存自动化目标：${result.labels.join('、')}`
        : `~${finalLabel}（已更新示例/参数）`,
    });
    revealSavedRecognizers();
    return true;
  } catch (error) {
    set({ error: error instanceof Error ? error.message : String(error) });
    return false;
  }
}

export async function addYoloExampleAction(
  set: SessionSet,
  get: SessionGet,
  deviceId: string,
  label: string,
  rect: readonly [number, number, number, number],
): Promise<number | null> {
  try {
    const result = await withDeviceSession(deviceId, () => addYoloExampleRpc(deviceId, label, rect));
    invalidateYoloExamples(label);
    applyWorkflowGraph(deviceId, result.graph, get().frames[deviceId], { applyStructure: true });
    useEventStore.getState().append(deviceId, 'recognizer_added', {
      message: `+${label} 示例（共 ${result.examples} 个）`,
    });
    return result.examples;
  } catch (error) {
    set({ error: error instanceof Error ? error.message : String(error) });
    return null;
  }
}

export async function createYoloRecognizerAction(
  set: SessionSet,
  get: SessionGet,
  deviceId: string,
  label: string,
  spec: Readonly<Record<string, unknown>>,
): Promise<boolean> {
  try {
    const result = await withDeviceSession(deviceId, () => createRecognizerRpc(deviceId, label, spec));
    for (const target of result.labels ?? [result.label]) invalidateYoloExamples(target);
    applyWorkflowGraph(deviceId, result.graph, get().frames[deviceId], { applyStructure: true });
    useEventStore.getState().append(deviceId, 'recognizer_added', {
      message: result.labels ? `已保存自动化目标：${result.labels.join('、')}` : `+${result.label} (AI 识别)`,
    });
    devLog(`新建 AI 识别器 ${result.label}`);
    revealSavedRecognizers();
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    set({ error: message });
    useEventStore.getState().append(deviceId, 'error', { message: `新建 AI 识别器失败: ${message}` });
    return false;
  }
}

export async function setRecognizerEnabledAction(
  set: SessionSet,
  get: SessionGet,
  deviceId: string,
  label: string,
  enabled: boolean,
): Promise<boolean> {
  const root = get().currentWorkflow?.root ?? '';
  const key = JSON.stringify([workflowRootKey(root), label]);
  const command = {};
  recognizerEnabledCommands.set(key, command);
  const isCurrent = (): boolean =>
    recognizerEnabledCommands.get(key) === command &&
    workflowRootKey(get().currentWorkflow?.root ?? '') === workflowRootKey(root);
  try {
    const result = await setRecognizerEnabledRpc(deviceId || undefined, label, enabled, root);
    if (!isCurrent()) return true;
    useGraphStore.getState().updateRecognizerEnabled(deviceId, label, result.enabled ?? enabled);
    // 高亮事件会复用frame detections；重新启用必须等新帧，不能复活旧分数。
    set((current) => ({
      frames: Object.fromEntries(
        Object.entries(current.frames).map(([id, frame]) => [
          id,
          {
            ...frame,
            detections: frame.detections.filter((item) => item.label !== label),
          },
        ]),
      ),
    }));
    // 画布/素材区的分数来自 graph.live：同样要清掉该识别器的旧命中，
    // 否则停用后界面还会停在上一次的 0.95；启用后也一样，等新帧再亮。
    for (const [id, live] of Object.entries(useGraphStore.getState().liveByDevice)) {
      if (!live.detections.some((item) => item.label === label)) {
        continue;
      }
      useGraphStore.getState().updateLive(id, {
        node: live.node,
        pending: live.pending,
        detections: live.detections.filter((item) => item.label !== label),
        activeStepIds: live.activeStepIds,
      });
    }
    return true;
  } catch (error) {
    if (isCurrent()) {
      const message = error instanceof Error ? error.message : String(error);
      set({ error: isUnknownMethodError(message) ? staleEngineHint(['recognizer.enabled']) : message });
    }
    return false;
  } finally {
    if (recognizerEnabledCommands.get(key) === command) recognizerEnabledCommands.delete(key);
  }
}

export async function setThresholdAction(
  set: SessionSet,
  _get: SessionGet,
  deviceId: string,
  label: string,
  threshold: number,
): Promise<void> {
  try {
    await setRecognizerThreshold(deviceId, label, threshold);
  } catch (error) {
    set({ error: error instanceof Error ? error.message : String(error) });
  }
}

export async function setRecognizerSearchAction(
  set: SessionSet,
  _get: SessionGet,
  deviceId: string,
  label: string,
  search: 'region' | 'full',
): Promise<void> {
  try {
    await setRecognizerSearchRpc(deviceId, label, search);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // 引擎是旧进程时没有 recognizer.search：界面上已经乐观切过去了，
    // 必须回滚 —— 否则用户看到「全屏」，引擎却还按原区域搜，滚动后只会显示未命中。
    useGraphStore.getState().updateRecognizerSearch(deviceId, label, search === 'full' ? 'region' : 'full');
    set({
      error: isUnknownMethodError(message) ? staleEngineHint(['recognizer.search']) : message,
    });
  }
}

export async function renameRecognizerAction(
  set: SessionSet,
  get: SessionGet,
  deviceId: string,
  label: string,
  to: string,
): Promise<{ refs: { nodes: number; edges: number; scores: number } } | null> {
  const root = get().currentWorkflow?.root ?? '';
  try {
    const result = await renameRecognizerRpc(deviceId, label, to);
    if (workflowRootKey(get().currentWorkflow?.root ?? '') !== workflowRootKey(root))
      return { refs: result.refs };
    clearTemplateCache([label, result.to]);
    invalidateYoloExamples(label);
    invalidateYoloExamples(result.to);
    set((current) => ({ frames: renamedFrameDetections(current.frames, label, result.to) }));
    applyWorkflowGraph(deviceId, result.graph, get().frames[deviceId], {
      applyStructure: true,
      renamedRecognizer: { from: label, to: result.to },
    });
    const flowSteps = 'flowSteps' in result.refs ? Number(result.refs.flowSteps) : 0;
    const changed = result.refs.nodes + result.refs.edges + result.refs.scores + flowSteps;
    useEventStore.getState().append(deviceId, 'recognizer_renamed', {
      node: label,
      message:
        `${result.from} → ${result.to}` +
        (changed > 0
          ? `（顺带更新 ${result.refs.nodes} 个界面 / ${result.refs.edges} 条边 / ${flowSteps} 个模块 / ${result.refs.scores} 处 $score 引用）`
          : '（没有被引用，只改了名字）'),
    });
    announceRecognizersChanged();
    return { refs: result.refs };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    set({ error: message });
    useEventStore.getState().append(deviceId, 'error', { message: `改名失败: ${message}` });
    return null;
  }
}

export async function removeRecognizerAction(
  set: SessionSet,
  get: SessionGet,
  deviceId: string,
  label: string,
): Promise<boolean> {
  try {
    const result = await removeRecognizerRpc(deviceId, label);
    applyWorkflowGraph(deviceId, result.graph, get().frames[deviceId], { applyStructure: true });
    useEventStore.getState().append(deviceId, 'recognizer_removed', {
      node: label,
      message: `-${label}（模板文件一起删了）`,
    });
    announceRecognizersChanged();
    return true;
  } catch (error) {
    // 被节点/边引用时引擎会拒绝并说清被谁用了 —— 那句话必须让用户看见（错误条 + 事件栏），
    // 只写日志的话表现就是"点了删除没反应"
    const message = error instanceof Error ? error.message : String(error);
    set({ error: message });
    useEventStore.getState().append(deviceId, 'error', { message: `删除失败: ${message}` });
    return false;
  }
}

/** 引擎重启：清掉「同 root/label 的并发启停」世代。 */
/** 刚保存的识别器这一帧还没命中：停在「命中」筛选会看不到它，切回「全部」。 */
function revealSavedRecognizers(): void {
  announceRecognizersChanged();
  if (useUiStore.getState().materialFilter === 'hit') useUiStore.getState().setMaterialFilter('all');
}

export function resetRecognizerControlState(): void {
  recognizerEnabledCommands.clear();
}
