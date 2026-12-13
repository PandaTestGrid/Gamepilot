/**
 * 右栏「详情」里的模块编辑：摘要 + 可折叠分组（动作 / 识别目标 / 模块设置）+ 常驻操作条。
 *
 * 结构原则：常用的（动作、识别目标）默认展开放上面，模块设置（常规/出错时/线段）默认收起；
 * 运行/删除固定在底部，不用滚到最下面才能点。
 */
import { ChevronDown, Play, Square } from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';

import { CallStepFields } from '@/features/graph/flow/steps/CallStepFields';
import { ClickStepFields } from '@/features/graph/flow/steps/ClickStepFields';
import { CondStepFields } from '@/features/graph/flow/steps/CondStepFields';
import { DelayStepFields } from '@/features/graph/flow/steps/DelayStepFields';
import { FlowStepSettingsPanel } from '@/features/graph/flow/FlowStepSettingsPanel';
import { InferenceStepFields } from '@/features/graph/flow/steps/InferenceStepFields';
import { KeyStepFields } from '@/features/graph/flow/steps/KeyStepFields';
import { ParallelStepFields } from '@/features/graph/flow/steps/ParallelStepFields';
import { TouchStepFields } from '@/features/graph/flow/steps/TouchStepFields';
import { parallelContainingStep } from '@/lib/flow/flow-structure-core';
import { LoopStepFields } from '@/features/graph/flow/steps/LoopStepFields';
import { SetvarStepFields } from '@/features/graph/flow/steps/SetvarStepFields';
import { StepSearchScope } from '@/features/graph/flow/steps/StepSearchScope';
import { SwipeStepFields } from '@/features/graph/flow/steps/SwipeStepFields';
import { AppStepFields } from '@/features/graph/flow/steps/AppStepFields';
import { TextStepFields } from '@/features/graph/flow/steps/TextStepFields';
import { TriggerStepFields } from '@/features/graph/flow/steps/TriggerStepFields';
import { isBlockMark } from '@/lib/flow/flow-structure';
import { flowStepTitle, isFlowHeadTriggerStep } from '@/lib/flow/flow-step-meta';
import { taskName } from '@/lib/workflow/task-name';
import { RecognizerPicker } from '@/components/recognizers/RecognizerPicker';
import { coerceStr } from '@/lib/coerce';
import { FLOW_EDIT_LOCKED_HINT } from '@/lib/flow/flow-edit-lock';
import { useCurrentWorkflowLive, useCurrentWorkflowRunning } from '@/lib/hooks/useLiveWorkflow';
import { mergeStepParams } from '@/lib/flow/merge-step-params';
import { cn } from '@/lib/utils';
import { activeDevice, useDeviceStore } from '@/stores/device.store';
import { graphForDevice, useGraphStore } from '@/stores/graph.store';
import { useLibraryStore } from '@/stores/library.store';
import { useSessionStore } from '@/stores/session.store';
import type { FlowStep, GraphData } from '@/types';

const inputCls =
  'h-6 w-full rounded-sm border border-line bg-canvas px-1.5 text-badge text-fg focus:border-brand focus:outline-none';

/** 详情里的可折叠分组（UE Details 的分类感，但不画卡片、只留分隔线）。 */
function DetailSection({
  title,
  badge,
  defaultOpen = true,
  children,
}: {
  readonly title: string;
  readonly badge?: string;
  readonly defaultOpen?: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="border-t border-line/60">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex h-7 w-full items-center gap-1.5 px-2 text-left text-badge font-medium text-dim hover:bg-raised/50 hover:text-fg"
      >
        <ChevronDown
          className={cn('size-3 shrink-0 transition-transform', !open && '-rotate-90')}
          strokeWidth={2}
        />
        <span className="min-w-0 truncate">{title}</span>
        {badge ? <span className="ml-auto shrink-0 text-[10px] font-normal text-faint">{badge}</span> : null}
      </button>
      {open ? <div className="space-y-2 px-2 pt-0.5 pb-2.5">{children}</div> : null}
    </section>
  );
}

export function FlowStepEditor({ step, graph: graphProp }: { step: FlowStep; graph?: GraphData }): ReactNode {
  const devices = useDeviceStore((state) => state.devices);
  const activeId = useDeviceStore((state) => state.activeId);
  const device = activeDevice(devices, activeId);
  const deviceKind = device?.kind;
  const canRun = device?.status === 'connected';
  /** 「跳出循环」没有出口：从它单跑没意义，执行按钮直接禁用 */
  const isLoopbreakStep = step.type === 'loopbreak';
  /** 「结束」跑一下就是把链结束掉，没有单跑的意义 */
  const isEndStep = step.type === 'end';
  const cannotRunAloneBase = isLoopbreakStep || isEndStep;
  const sessionRunning = useCurrentWorkflowRunning();
  const lockEdits = useCurrentWorkflowLive();
  const runningStartStep = useSessionStore((state) =>
    activeId ? (state.runningStartStep[activeId] ?? null) : null,
  );
  const liveStepId = useGraphStore((state) =>
    activeId ? (state.liveByDevice[activeId]?.node ?? null) : null,
  );
  const startRun = useSessionStore((state) => state.startRun);
  const stopRun = useSessionStore((state) => state.stopRun);
  const storeGraph = useGraphStore((state) => graphForDevice(state, activeId));
  const graph = graphProp ?? storeGraph;
  const insideParallel = Boolean(parallelContainingStep(graph?.flow?.steps ?? [], step.id));
  const cannotRunAlone = cannotRunAloneBase || insideParallel;
  const updateFlowStep = useGraphStore((state) => state.updateFlowStep);
  const removeFlowStep = useGraphStore((state) => state.removeFlowStep);
  const workflows = useLibraryStore((state) => state.workflows);
  const currentWorkflowRoot = useSessionStore((state) => state.currentWorkflow?.root ?? '');
  const currentWorkflowName = useMemo(() => {
    const matched = workflows.find((item) => item.root === currentWorkflowRoot);
    return matched?.name ?? (currentWorkflowRoot ? taskName(currentWorkflowRoot) : '');
  }, [workflows, currentWorkflowRoot]);

  const steps = graph?.flow?.steps ?? [];
  const index = steps.findIndex((item) => item.id === step.id);
  const isHeadTrigger = index >= 0 && isFlowHeadTriggerStep(step, index);
  const activeStepIds = useGraphStore((state) => state.liveByDevice[activeId]?.activeStepIds);
  const running =
    sessionRunning &&
    (isHeadTrigger ||
      (activeStepIds ? activeStepIds.includes(step.id) : liveStepId === step.id) ||
      runningStartStep === step.id);
  const recognizerLabels = useMemo(
    () => (graph?.recognizers ?? []).map((item) => item.label),
    [graph?.recognizers],
  );
  const params = useMemo(() => ({ ...(step.params ?? {}) }), [step.params]);
  const patchParams = (patch: Record<string, unknown>): void => {
    if (lockEdits) {
      return;
    }
    void updateFlowStep(step.id, { params: mergeStepParams(params, patch) });
  };

  const skippable = !isHeadTrigger && !isBlockMark(step.type);
  const hasImageConfig =
    step.type === 'click' || step.type === 'hold' || step.type === 'wait' || step.type === 'cond';
  const recType = graph?.recognizers.find((item) => item.label === params.rec)?.type;
  const skipLabel = step.type === 'loop' ? '跳过循环' : step.type === 'cond' ? '跳过条件' : '跳过';

  return (
    <div className="@container flex h-full min-h-0 flex-col text-badge" data-testid="flow-step-editor">
      <div className="min-h-0 flex-1 overflow-auto">
        {/* 摘要：模块名 / 类型 / id；跳过开关放右上角（常用、占位小） */}
        <div className="flex items-start justify-between gap-2 border-b border-line/60 px-2 py-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="truncate font-medium text-fg">{flowStepTitle(step)}</span>
              {step.disabled ? (
                <span className="shrink-0 rounded-sm bg-raised px-1 py-px text-[10px] text-pending">
                  已跳过
                </span>
              ) : null}
              {lockEdits ? (
                <span
                  className="shrink-0 rounded-sm bg-raised px-1 py-px text-[10px] text-faint"
                  title={FLOW_EDIT_LOCKED_HINT}
                >
                  运行中锁定
                </span>
              ) : null}
            </div>
            <div className="mt-1 flex min-w-0 items-center gap-1.5 text-[10px] text-faint">
              <span className="shrink-0 rounded-sm border border-line px-1 py-px font-mono text-dim">
                {step.type}
              </span>
              <span className="truncate font-mono">{step.id}</span>
            </div>
          </div>
          {skippable ? (
            <label
              className="flex shrink-0 cursor-pointer items-center gap-1 rounded-sm border border-line px-1.5 py-0.5 text-[10px] text-dim hover:border-brand/40 hover:text-fg"
              title={`${skipLabel}：运行时忽略这个模块`}
            >
              <input
                type="checkbox"
                checked={Boolean(step.disabled)}
                disabled={lockEdits}
                onChange={(event) => void updateFlowStep(step.id, { disabled: event.target.checked })}
              />
              {skipLabel}
            </label>
          ) : null}
        </div>

        <DetailSection title="动作" badge={step.type}>
          {isHeadTrigger ? (
            <TriggerStepFields
              stepType={step.type}
              params={params}
              onChangeTypeAndParams={(nextType, nextParams) => {
                if (lockEdits) {
                  return;
                }
                void updateFlowStep(step.id, { type: nextType, params: nextParams });
              }}
              onPatchParams={patchParams}
            />
          ) : null}

          {step.type === 'click' || step.type === 'hold' ? (
            <ClickStepFields
              stepId={step.id}
              stepType={step.type}
              params={params}
              recognizerLabels={recognizerLabels}
              part="mode"
              onPatch={patchParams}
            />
          ) : null}

          {step.type === 'swipe' ? (
            <SwipeStepFields stepId={step.id} params={params} onPatch={patchParams} />
          ) : null}

          {step.type === 'delay' ? <DelayStepFields params={params} onPatch={patchParams} /> : null}

          {step.type === 'key' ? (
            <KeyStepFields params={params} deviceKind={deviceKind} onPatch={patchParams} />
          ) : null}

          {step.type === 'wait' ? (
            <div className="grid grid-cols-2 gap-1.5">
              <label className="block space-y-0.5">
                <span className="text-faint">超时 (ms)</span>
                <input
                  type="number"
                  min={100}
                  step={500}
                  value={Number(params.timeout_ms ?? 10000)}
                  onChange={(e) =>
                    patchParams({ timeout_ms: Math.max(100, Number(e.target.value) || 10000) })
                  }
                  className={inputCls}
                />
              </label>
              <label className="block space-y-0.5">
                <span className="text-faint">稳定帧数</span>
                <input
                  type="number"
                  min={1}
                  max={30}
                  value={Number(params.stable_frames ?? 2)}
                  onChange={(e) => patchParams({ stable_frames: Math.max(1, Number(e.target.value) || 2) })}
                  className={inputCls}
                />
              </label>
            </div>
          ) : null}

          {step.type === 'app' && <AppStepFields params={params} onPatch={patchParams} />}
          {step.type === 'text' ? <TextStepFields params={params} onPatch={patchParams} /> : null}

          {step.type === 'call' ? (
            <CallStepFields
              params={params}
              workflows={workflows}
              currentName={currentWorkflowName}
              onPatch={patchParams}
            />
          ) : null}

          {step.type === 'parallel' ? <ParallelStepFields params={params} onPatch={patchParams} /> : null}
          {step.type === 'touch' ? <TouchStepFields params={params} onPatch={patchParams} /> : null}
          {step.type === 'loop' ? <LoopStepFields params={params} onPatch={patchParams} /> : null}
          {step.type === 'setvar' ? <SetvarStepFields params={params} onPatch={patchParams} /> : null}
          {step.type === 'inference' ? (
            <InferenceStepFields params={params} onPatch={patchParams} disabled={lockEdits} />
          ) : null}

          {insideParallel ? (
            <p className="text-badge text-faint">并行分支内不能从中间运行，请从并行模块开始。</p>
          ) : null}
          {isEndStep ? (
            <p className="text-[10px] leading-snug text-faint">
              到此为止：执行到这里就结束本次运行，不会再走后面的步骤（条件/循环的某一支要提前收尾时用）。
            </p>
          ) : null}
          {!hasImageConfig && step.type !== 'inference' ? (
            <p className="text-[10px] leading-snug text-faint">此模块不需要图像配置。</p>
          ) : null}
        </DetailSection>

        {hasImageConfig ? (
          <DetailSection title="识别目标" badge={recType === 'yolo' ? 'AI 识别' : '图像'}>
            {step.type === 'click' || step.type === 'hold' ? (
              <ClickStepFields
                stepId={step.id}
                stepType={step.type}
                params={params}
                recognizerLabels={recognizerLabels}
                previewSide
                part="image"
                onPatch={patchParams}
              />
            ) : null}

            {step.type === 'wait' ? (
              <div className="space-y-1">
                <RecognizerPicker
                  previewSide
                  flowStepId={step.id}
                  value={coerceStr(params.rec)}
                  labels={recognizerLabels}
                  onChange={(rec) => patchParams({ rec })}
                />
                <StepSearchScope value={params.search} onChange={(search) => patchParams({ search })} />
              </div>
            ) : null}

            {step.type === 'cond' ? (
              <CondStepFields
                params={params}
                recognizerLabels={recognizerLabels}
                flowStepId={step.id}
                previewSide
                onPatch={patchParams}
              />
            ) : null}
          </DetailSection>
        ) : null}

        {!isHeadTrigger ? (
          <DetailSection title="模块设置" defaultOpen={false} badge="高级">
            <FlowStepSettingsPanel step={step} allSteps={steps} />
          </DetailSection>
        ) : null}
      </div>

      {/* 常驻操作条：不管滚到哪，运行/删除都在这 */}
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-t border-line bg-panel px-2 py-1.5">
        <button
          type="button"
          data-testid="flow-step-editor-run"
          aria-label={running ? '停止运行' : '从此模块运行'}
          disabled={!canRun || (cannotRunAlone && !running)}
          title={
            isLoopbreakStep
              ? '「跳出循环」没有出口，只能从循环体内跑到这里，单跑没有意义'
              : isEndStep
                ? '「结束」单跑就是把链结束掉，没有意义'
                : !canRun
                  ? '请先连接设备'
                  : running
                    ? '停止运行'
                    : insideParallel
                      ? '并行分支内不能从中间运行，请从并行模块开始'
                      : '从本模块开始运行'
          }
          onClick={() => {
            if (!activeId || !canRun) {
              return;
            }
            if (running) {
              void stopRun(activeId);
            } else {
              void startRun(activeId, step.id);
            }
          }}
          className={
            running
              ? 'inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-sm border border-err/50 bg-err/15 px-2 text-badge text-err hover:bg-err/25 disabled:cursor-not-allowed disabled:opacity-40'
              : 'inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-sm bg-brand px-2 text-badge font-medium text-[#0b0d12] hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40'
          }
        >
          {running ? (
            <>
              <Square className="size-3 fill-current" strokeWidth={1.75} />
              <span className="hidden @[250px]:inline">停止运行</span>
              <span className="@[250px]:hidden">停止</span>
            </>
          ) : (
            <>
              <Play className="size-3" strokeWidth={1.75} />
              <span className="hidden @[250px]:inline">从此模块运行</span>
              <span className="@[250px]:hidden">运行</span>
            </>
          )}
        </button>
        {!isHeadTrigger ? (
          <button
            type="button"
            disabled={lockEdits}
            title={lockEdits ? FLOW_EDIT_LOCKED_HINT : '删除此模块'}
            aria-label="删除模块"
            onClick={() => void removeFlowStep(step.id)}
            className="ml-auto h-6 whitespace-nowrap rounded-sm border border-line px-2 text-badge text-dim hover:border-err/40 hover:bg-err/10 hover:text-err disabled:cursor-not-allowed disabled:opacity-40"
          >
            <span className="hidden @[250px]:inline">删除模块</span>
            <span className="@[250px]:hidden">删除</span>
          </button>
        ) : null}
      </div>
    </div>
  );
}
