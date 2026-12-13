/**
 * Jev 自动化积木面板（工作流主编辑区的「Jev」页签）。
 *
 * 顶部：目标 / 识别器多选 / 间隔 / 置信度 / 最大步数（运行/停止在主编辑区顶部工具条，与流程一致）；
 * 中间：左模块栏 / 积木画布 / 右侧详情（选中积木才展开，三栏都可拖宽）；
 * 底部：可折叠的决策日志（开始运行自动展开）。
 * 编辑先改本地图，300ms 防抖自动写 `jev.json`；运行中锁编辑。
 */
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Group, Panel, Separator } from 'react-resizable-panels';

import { JevBlockDragProvider } from '@/features/jev/JevBlockDrag';
import { JevCanvas } from '@/features/jev/JevCanvas';
import { JevDecisionLog } from '@/features/jev/JevDecisionLog';
import { JevEmptyState } from '@/features/jev/JevEmptyState';
import { JevHeader } from '@/features/jev/JevHeader';
import { JevInspector } from '@/features/jev/JevInspector';
import { JevPalette } from '@/features/jev/JevPalette';
import { JEV_EVENT_TYPES } from '@/features/jev/jev-labels';
import { loadJevPositions, saveJevPositions } from '@/features/jev/jev-positions';
import { useJevEditor } from '@/features/jev/use-jev-editor';
import { useJevRun } from '@/features/jev/use-jev-run';
import { JEV_LAYOUT, JEV_ROW_LAYOUT } from '@/layout/shell/layout-specs';
import { JEV_PANEL_SIZES, useJevPanelLayout } from '@/features/jev/use-jev-panel-layout';
import { PanelShell } from '@/layout/shell/PanelShell';
import { useWorkflowExecution } from '@/layout/run/useWorkflowExecution';
import type { JevBlockPreset } from '@/lib/jev/jev-compile';
import { useErrorToast } from '@/lib/use-error-toast';
import { useDeviceStore } from '@/stores/device.store';
import type { WorkflowExecution } from '@/stores/execution.store';
import { useEventStore } from '@/stores/event.store';
import { rawFor, useGraphStore } from '@/stores/graph.store';
import { useJevModelStore } from '@/stores/jevModel.store';
import { useSessionStore } from '@/stores/session.store';
import { useUiStore } from '@/stores/ui.store';

function JevPanelBody({ embedded = false }: { embedded?: boolean }): ReactNode {
  const workflowRoot = useSessionStore((state) => state.currentWorkflow?.root ?? '');
  const editor = useJevEditor(workflowRoot);
  const deviceId = useDeviceStore((state) => state.activeId);
  const jevConfig = useJevModelStore((state) => state.config);
  const raw = useGraphStore((state) => rawFor(state, deviceId ?? ''));
  const recognizerLabels = useMemo(() => Object.keys(raw?.recognizers ?? {}), [raw]);
  const events = useEventStore((state) => (deviceId ? state.events[deviceId] : undefined));
  const run = useJevRun(deviceId, workflowRoot);
  const [starting, setStarting] = useState(false);
  const startGuard = useRef(false);

  const selectedBlock = editor.selectedBlock;
  const selectedId = editor.selectedId;
  const {
    topLayout,
    rowLayout,
    paletteRef,
    inspectorRef,
    logRef,
    paletteOpen,
    setPaletteOpen,
    logOpen,
    setLogOpen,
  } = useJevPanelLayout(selectedId, run.running);

  const busy = editor.loadState !== 'ready';
  const locked = busy || starting || run.pending || run.running;
  const missingKey = !jevConfig.apiKey.trim();

  // 工作流里改名/删掉的识别器：jev.json 里的旧 label 不能带进运行（引擎会报不存在）。
  // 有识别器列表时按当前工作流过滤；没有识别器列表（还没加载图）时不动，避免误清空。
  const loadState = editor.loadState;
  const selectedRecognizers = editor.meta.recognizers;
  const updateMeta = editor.updateMeta;
  useEffect(() => {
    if (loadState !== 'ready' || recognizerLabels.length === 0) {
      return;
    }
    const available = new Set(recognizerLabels);
    const kept = selectedRecognizers.filter((label) => available.has(label));
    if (kept.length !== selectedRecognizers.length) {
      updateMeta({ recognizers: kept });
    }
  }, [loadState, selectedRecognizers, updateMeta, recognizerLabels]);

  const openSettings = useCallback(() => {
    useUiStore.getState().openSettings('jev');
  }, []);

  const logEvents = useMemo(() => {
    const runId = run.sameWorkflow ? run.runId : null;
    const list = (events ?? []).filter((event) => JEV_EVENT_TYPES.has(String(event.type)));
    const scoped = runId ? list.filter((event) => event.extra?.runId === runId) : list;
    return [...scoped].slice(-60).reverse();
  }, [events, run.sameWorkflow, run.runId]);

  const activeBlockId = useMemo(
    () => logEvents.find((event) => event.type === 'jev_action' && event.node)?.node ?? null,
    [logEvents],
  );

  const answers = useMemo(() => {
    const result: Record<string, { value: string; confidence: number }> = {};
    for (const event of logEvents) {
      if (event.type !== 'jev_answer') {
        continue;
      }
      const list = event.extra?.answers;
      if (!Array.isArray(list)) {
        continue;
      }
      for (const item of list) {
        if (!item || typeof item !== 'object') {
          continue;
        }
        const data = item as Record<string, unknown>;
        const id = typeof data.questionId === 'string' ? data.questionId : '';
        if (!id || result[id]) {
          continue;
        }
        const value =
          typeof data.value === 'string' || typeof data.value === 'number'
            ? String(data.value)
            : '';
        const confidence = typeof data.confidence === 'number' ? data.confidence : 0;
        result[id] = { value, confidence };
      }
    }
    return result;
  }, [logEvents]);

  const lastActionText = useMemo(() => {
    const event = logEvents.find((item) => item.type === 'jev_action');
    if (!event) {
      return null;
    }
    const extra = event.extra;
    const action = extra?.action as Record<string, unknown> | undefined;
    const label =
      (typeof action?.label === 'string' && action.label) ||
      (typeof action?.id === 'string' && action.id) ||
      '动作';
    const result = typeof extra?.result === 'string' ? extra.result : '';
    return event.message.trim() || `${label}${result ? ` · ${result}` : ''}`;
  }, [logEvents]);

  const runDisabledReason = useMemo(() => {
    if (!deviceId) {
      return '未连接设备';
    }
    if (!workflowRoot) {
      return '没有打开工作流';
    }
    if (!run.ready) {
      return '正在读取运行状态';
    }
    return null;
  }, [deviceId, workflowRoot, run.ready]);

  const answerPorts = useMemo(() => {
    const selected = editor.selectedId;
    const connected = (port: 'target' | 'direction' | 'from' | 'to'): boolean =>
      Boolean(
        selected && editor.graph.edges.some((edge) => edge.target === selected && edge.targetHandle === port),
      );
    return {
      target: connected('target'),
      direction: connected('direction'),
      from: connected('from'),
      to: connected('to'),
    };
  }, [editor.graph.edges, editor.selectedId]);

  const start = useCallback(async (): Promise<void> => {
    if (startGuard.current || locked || missingKey) {
      return;
    }
    startGuard.current = true;
    setStarting(true);
    try {
      const config = useJevModelStore.getState().config;
      const provider = {
        baseUrl: config.baseUrl.trim(),
        model: config.model.trim(),
        apiKey: config.apiKey.trim(),
      };
      // 先 flush 自动保存；保存失败/配置不完整时不启动旧文档。
      // 同时把当前工作流（含识别器）同步给引擎：否则引擎可能按磁盘旧图报“识别器不存在”。
      await useGraphStore
        .getState()
        .flushWorkflowToEngine({ force: true })
        .catch(() => undefined);
      if (await editor.save()) {
        await run.start(provider);
      }
    } finally {
      startGuard.current = false;
      setStarting(false);
    }
  }, [editor, locked, missingKey, run]);

  /**
   * 「怎么执行」注册给顶部工具条 —— 和流程 / 策略同一套 ▶ / ■ 按钮；
   * 面板头部不再放「运行 / 停止」文字按钮。
   */
  const deviceName = useDeviceStore(
    (state) => state.devices.find((device) => device.id === state.activeId)?.name ?? null,
  );
  const execution = useMemo<WorkflowExecution>(
    () => ({
      label: 'Jev',
      running: run.running,
      pending: run.pending,
      deviceName,
      startBlockedReason: runDisabledReason ?? (missingKey ? '未配置 AI API Key（设置 → AI 自动）' : null),
      stopBlockedReason: run.pending
        ? '正在停止…'
        : !run.sameWorkflow
          ? '当前工作流不是正在运行的那份'
          : null,
      start: () => void start(),
      stop: () => void run.stop(),
    }),
    [deviceName, missingKey, run, runDisabledReason, start],
  );
  useWorkflowExecution('jev', execution);

  const error = editor.error ?? run.error;
  useErrorToast(error);
  const addBlockAt = useCallback(
    (preset: JevBlockPreset, position: { x: number; y: number }): void => {
      // 拖进来的位置直接落盘到 jev-positions（画布坐标），下次打开还在原地。
      const id = editor.addBlock(preset);
      saveJevPositions(workflowRoot, { ...loadJevPositions(workflowRoot), [id]: position });
    },
    [editor, workflowRoot],
  );
  const patchBlock = useCallback(
    (id: string, patch: Record<string, unknown>): void => {
      const block = editor.graph.blocks.find((item) => item.id === id);
      if (!block) {
        return;
      }
      if (block.kind === 'question') {
        editor.updateQuestion(id, patch);
      } else if (block.kind === 'action') {
        editor.updateAction(id, patch);
      } else {
        editor.updateStop(id, patch);
      }
    },
    [editor],
  );

  const content = (
    <div className="flex h-full min-h-0 flex-col">
      <JevHeader
        meta={editor.meta}
        recognizerLabels={recognizerLabels}
        locked={locked}
        running={run.running}
        step={run.step}
        missingKey={missingKey}
        lastAction={lastActionText}
        runDisabledReason={runDisabledReason}
        onUpdateMeta={editor.updateMeta}
        onOpenSettings={openSettings}
      />
      <Group
        id={JEV_LAYOUT.id}
        orientation="vertical"
        defaultLayout={topLayout.defaultLayout}
        onLayoutChanged={topLayout.onLayoutChanged}
        groupRef={topLayout.groupRef}
        className="min-h-0 flex-1"
      >
        <Panel id="main" minSize="160px" style={{ overflow: 'hidden' }}>
          <Group
            id={JEV_ROW_LAYOUT.id}
            orientation="horizontal"
            defaultLayout={rowLayout.defaultLayout}
            onLayoutChanged={rowLayout.onLayoutChanged}
            groupRef={rowLayout.groupRef}
            className="h-full min-h-0"
          >
            <Panel
              id="palette"
              defaultSize={`${JEV_PANEL_SIZES.paletteDefault}px`}
              minSize={`${JEV_PANEL_SIZES.paletteMin}px`}
              maxSize={`${JEV_PANEL_SIZES.paletteMax}px`}
              groupResizeBehavior="preserve-pixel-size"
              collapsible
              collapsedSize={`${JEV_PANEL_SIZES.paletteCollapsed}px`}
              panelRef={paletteRef}
              onResize={() => {
                const collapsed = paletteRef.current?.isCollapsed() ?? false;
                if (paletteOpen !== !collapsed) {
                  setPaletteOpen(!collapsed);
                }
              }}
              style={{ overflow: 'hidden' }}
            >
              <div className="flex h-full min-h-0 flex-col bg-panel">
                <div className="flex h-[26px] shrink-0 items-center gap-1 border-b border-line px-1">
                  <button
                    type="button"
                    data-testid="jev-palette-toggle"
                    onClick={() => setPaletteOpen(!paletteOpen)}
                    title={paletteOpen ? '收起模块栏（也可把右侧竖线拖到底）' : '展开模块栏'}
                    className="flex size-5 shrink-0 items-center justify-center rounded-sm text-dim hover:bg-raised hover:text-fg"
                  >
                    {paletteOpen ? <ChevronLeft className="size-3" /> : <ChevronRight className="size-3" />}
                  </button>
                  {paletteOpen ? <span className="px-1 text-badge text-dim">模块</span> : null}
                </div>
                <JevPalette
                  onAdd={editor.addBlock}
                  onLoadMatch3={() => editor.loadMatch3Template(recognizerLabels)}
                  disabled={locked}
                />
              </div>
            </Panel>
            <Separator className="w-px bg-line transition-colors hover:bg-brand" title="拖动改模块栏宽度" />
            <Panel
              id="canvas"
              minSize="200px"
              groupResizeBehavior="preserve-relative-size"
              style={{ overflow: 'hidden' }}
            >
              <div className="relative h-full min-h-0">
                <JevCanvas
                  graph={editor.graph}
                  selectedId={editor.selectedId}
                  activeId={run.running ? activeBlockId : null}
                  workflowRoot={workflowRoot}
                  locked={locked}
                  onSelect={editor.select}
                  onConnect={editor.connect}
                  onRemoveEdge={editor.removeEdge}
                  onRemoveBlock={editor.removeBlock}
                  onAddAt={addBlockAt}
                  onPatchBlock={patchBlock}
                  answers={answers}
                />
                {editor.graph.blocks.length === 0 ? (
                  <JevEmptyState
                    disabled={locked}
                    onMinimal={() => editor.loadMinimalTemplate(recognizerLabels)}
                    onMatch3={() => editor.loadMatch3Template(recognizerLabels)}
                  />
                ) : null}
              </div>
            </Panel>
            <Separator
              className={
                selectedBlock
                  ? 'w-px shrink-0 bg-line transition-colors hover:bg-brand'
                  : 'pointer-events-none w-px shrink-0 opacity-0'
              }
              title="拖动改详情宽度"
            />
            <Panel
              id="inspector"
              defaultSize={`${JEV_PANEL_SIZES.inspectorDefault}px`}
              minSize={`${JEV_PANEL_SIZES.inspectorMin}px`}
              maxSize={`${JEV_PANEL_SIZES.inspectorMax}px`}
              groupResizeBehavior="preserve-pixel-size"
              collapsible
              collapsedSize="0px"
              panelRef={inspectorRef}
              style={{ overflow: 'hidden' }}
            >
              {selectedBlock ? (
                <div className="h-full min-h-0 border-l border-line bg-panel">
                  <JevInspector
                    block={selectedBlock}
                    locked={locked}
                    answerConnected={answerPorts}
                    onChangeQuestion={(patch) => {
                      if (editor.selectedId) {
                        editor.updateQuestion(editor.selectedId, patch);
                      }
                    }}
                    onChangeAction={(patch) => {
                      if (editor.selectedId) {
                        editor.updateAction(editor.selectedId, patch);
                      }
                    }}
                    onChangeStop={(patch) => {
                      if (editor.selectedId) {
                        editor.updateStop(editor.selectedId, patch);
                      }
                    }}
                    onRemove={() => {
                      if (editor.selectedId) {
                        editor.removeBlock(editor.selectedId);
                      }
                    }}
                    onClose={() => editor.select(null)}
                  />
                </div>
              ) : null}
            </Panel>
          </Group>
        </Panel>
        <Separator className="h-px bg-line transition-colors hover:bg-brand" title="拖动改决策日志高度" />
        <Panel
          id="log"
          defaultSize={`${JEV_PANEL_SIZES.logDefault}px`}
          minSize="60px"
          maxSize="520px"
          groupResizeBehavior="preserve-pixel-size"
          collapsible
          collapsedSize={`${JEV_PANEL_SIZES.logCollapsed}px`}
          panelRef={logRef}
          onResize={() => {
            const collapsed = logRef.current?.isCollapsed() ?? false;
            if (logOpen !== !collapsed) {
              setLogOpen(!collapsed);
            }
          }}
          style={{ overflow: 'hidden' }}
        >
          <JevDecisionLog
            events={logEvents}
            running={run.running && run.sameWorkflow}
            step={run.step}
            collapsed={!logOpen}
            onToggle={() => setLogOpen(!logOpen)}
          />
        </Panel>
      </Group>
    </div>
  );

  return embedded ? (
    <JevBlockDragProvider>{content}</JevBlockDragProvider>
  ) : (
    <PanelShell title="Jev 自动">
      <JevBlockDragProvider>{content}</JevBlockDragProvider>
    </PanelShell>
  );
}

/** 切工作流时按 root 重新挂载，重新读该工作流目录下的 `jev.json`。 */
export function JevPanel({ embedded = false }: { embedded?: boolean } = {}): ReactNode {
  const workflowRoot = useSessionStore((state) => state.currentWorkflow?.root ?? '');
  return <JevPanelBody key={`${workflowRoot}:${embedded ? 'embedded' : 'drawer'}`} embedded={embedded} />;
}
