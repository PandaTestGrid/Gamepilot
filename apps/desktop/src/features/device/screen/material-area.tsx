/**
 * 底部素材区：识别器缩略图 + 分数/启停/改名/删除 + 使用关系跳转 + 搜索筛选 + 分组折叠。
 *
 * 实时识别分数只驱动这一块（ConnectedMaterialArea 用 selector 缓存快照），不带动画面栏外壳。
 */
import {
  ChevronDown,
  ChevronUp,
  Link2,
  Loader2,
  Pencil,
  Power,
  ScanText,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { PanelImperativeHandle } from 'react-resizable-panels';
import { useShallow } from 'zustand/react/shallow';
import { shallow } from 'zustand/shallow';

import { RecordTools } from '@/features/device/record/RecordTools';
import { StatusDot } from '@/layout/shell/PanelShell';
import { TemplateThumb } from '@/layout/shell/TemplateThumb';
import { YoloExampleGallery } from '@/components/yolo/YoloExampleGallery';
import { openAiRecognizerEditor } from '@/lib/window/open-ai-editor';
import { searchMaterials } from '@/lib/material-search';
import { checkRecognizerName, trimRecognizerName } from '@/lib/recognizer/recognizer-name';
import { collectRecognizerUsage, describeRecognizerUsage, nodeRef } from '@/lib/recognizer/recognizer-usage';
import { cn } from '@/lib/utils';
import { graphForDevice, useGraphStore } from '@/stores/graph.store';
import { useDeviceStore } from '@/stores/device.store';
import { useSessionStore } from '@/stores/session.store';
import { useUiStore } from '@/stores/ui.store';
import type { RecognizerView } from '@/types';
const EMPTY_RECOGNIZERS: readonly RecognizerView[] = [];

/* ---------------------------------------------------------- 底部素材区 */

/** 这一帧"命中"了吗：待确认/稳定都算命中，只有 idle 是没命中。 */
function isHit(item: RecognizerView): boolean {
  return item.enabled !== false && item.state !== 'idle';
}

/** selector 自己缓存等价的快照，避免 updateLive 重建其它设备 view 导致无效通知。 */
function createMaterialRecognizerSelector(deviceId: string) {
  let previous = EMPTY_RECOGNIZERS;
  return (state: Parameters<typeof graphForDevice>[0]): readonly RecognizerView[] => {
    const next = graphForDevice(state, deviceId)?.recognizers ?? EMPTY_RECOGNIZERS;
    if (next.length !== previous.length || next.some((item, index) => !shallow(item, previous[index]))) {
      previous = next;
    }
    return previous;
  };
}

/** 实时识别分数仅驱动素材区，不再经过画面栏外壳。 */
export function ConnectedMaterialArea({
  deviceId,
  panelRef,
  embedded = false,
  variant = 'list',
  alwaysOpen = false,
}: {
  deviceId: string;
  panelRef: React.RefObject<PanelImperativeHandle | null>;
  /** 嵌在左栏停靠组里时用：标题行由 dock 负责 */
  embedded?: boolean;
  /** list = 行视图；grid = UE Content Browser 式缩略图网格 */
  variant?: 'list' | 'grid';
  /** 内容浏览器里没有自己的 Panel：永远展开，忽略 ui.store.materialOpen */
  alwaysOpen?: boolean;
}): ReactNode {
  const selectRecognizers = useMemo(() => createMaterialRecognizerSelector(deviceId), [deviceId]);
  const recognizers = useGraphStore(selectRecognizers);
  return (
    <MaterialArea
      deviceId={deviceId}
      recognizers={recognizers}
      panelRef={panelRef}
      embedded={embedded}
      variant={variant}
      alwaysOpen={alwaysOpen}
    />
  );
}

/** 导出只为单测直接渲染这一格（不用把 <img> 量测、指针坐标那一整套搭起来）。 */
export function MaterialArea({
  deviceId,
  recognizers,
  panelRef,
  embedded = false,
  variant = 'list',
  alwaysOpen = false,
}: {
  deviceId: string;
  recognizers: readonly RecognizerView[];
  /** 自己那一格的面板句柄：收起/展开是命令式的（Panel 的 collapse/expand） */
  panelRef: React.RefObject<PanelImperativeHandle | null>;
  /** 嵌在左栏 dock 里：标题行由 dock 负责 */
  embedded?: boolean;
  /** list = 行视图；grid = UE Content Browser 式缩略图网格 */
  variant?: 'list' | 'grid';
  /** 内容浏览器里没有自己的 Panel：永远展开，忽略 ui.store.materialOpen */
  alwaysOpen?: boolean;
}): ReactNode {
  // 筛选放 store：换设备/面板重挂之后选择还在（和 controlMode 那些一个规矩）
  const filter = useUiStore((state) => state.materialFilter);
  const setFilter = useUiStore((state) => state.setMaterialFilter);
  const materialOpen = useUiStore((state) => state.materialOpen);
  const setOpen = useUiStore((state) => state.setMaterialOpen);
  const open = alwaysOpen || materialOpen;
  // AI 识别不再弹全屏 modal：点入口把中间编辑器区切成 AI 识别面板（VSCode 风格）。
  const aiEditor = useUiStore((state) => state.aiEditor);
  const rename = useSessionStore((state) => state.renameRecognizer);
  const removeRecognizer = useSessionStore((state) => state.removeRecognizer);
  const setRecognizerEnabled = useSessionStore((state) => state.setRecognizerEnabled);
  const deviceConnected = useDeviceStore(
    (state) => state.devices.find((device) => device.id === deviceId)?.status === 'connected',
  );
  const [toggling, setToggling] = useState<ReadonlySet<string>>(new Set());
  const togglesInFlight = useRef(new Set<string>());
  const workflowRoot = useSessionStore((state) => state.currentWorkflow?.root ?? '');
  const toggleRecognizer = async (item: RecognizerView): Promise<void> => {
    const key = `${workflowRoot}:${deviceId}:${item.label}`;
    if (togglesInFlight.current.has(key)) return;
    togglesInFlight.current.add(key);
    setToggling(new Set(togglesInFlight.current));
    try {
      await setRecognizerEnabled(deviceId, item.label, item.enabled === false);
    } finally {
      togglesInFlight.current.delete(key);
      setToggling(new Set(togglesInFlight.current));
    }
  };
  // 引用关系只取结构字段：运行节点/识别分数变动不必重算素材引用。
  const [nodes, edges, flow] = useGraphStore(
    useShallow((state) => {
      const graph = graphForDevice(state, deviceId);
      return [graph?.nodes, graph?.edges, graph?.flow] as const;
    }),
  );
  const graph = useMemo(
    () =>
      nodes && edges
        ? {
            deviceId,
            nodes,
            edges,
            flow,
            recognizers: EMPTY_RECOGNIZERS,
            variables: [],
            activeNodeId: null,
            pendingNodeId: null,
          }
        : undefined,
    [deviceId, nodes, edges, flow],
  );
  const selectedNodeId = useGraphStore((state) => state.selectedNodeId);
  const focusNode = useGraphStore((state) => state.focusNode);
  // 正在改名的行：值 + 校验错误（null = 可以提交）
  const [editing, setEditing] = useState<{ label: string; value: string; error: string | null } | null>(null);
  const [query, setQuery] = useState('');
  const [galleryRevision, setGalleryRevision] = useState(0);
  const [collapsedGroups, setCollapsedGroups] = useState({ ai: false, template: false, text: false });
  // 这次编辑是否已经了结（提交成功 / Esc 取消）：输入框卸载时浏览器还会补一个 blur，
  // 不挡住的话同一个改名会发两遍（第二遍必然报"识别器不存在"）
  const finished = useRef(false);
  // 中间编辑器里的 AI 识别面板是否开着（本设备）：关掉时刷新一次示例缩略图
  const aiEditorOpenHere = aiEditor?.deviceId === deviceId;
  const aiEditorWasOpen = useRef(aiEditorOpenHere);

  const hits = useMemo(() => recognizers.filter(isHit), [recognizers]);
  const rows = useMemo(() => {
    const pool = filter === 'hit' ? hits : recognizers;
    return searchMaterials(pool, query, (item) =>
      describeRecognizerUsage(collectRecognizerUsage(graph, item.label)),
    );
  }, [filter, hits, recognizers, query, graph]);
  const searchActive = query.trim().length > 0;
  // AI、图像模板（含颜色识别）、文字各自独立展开，实时分数更新不重置展开状态。
  const aiRows = useMemo(() => rows.filter((item) => item.type === 'yolo'), [rows]);
  const templateRows = useMemo(
    () => rows.filter((item) => item.type === 'template' || item.type === 'color'),
    [rows],
  );
  const textRows = useMemo(() => rows.filter((item) => item.type === 'ocr'), [rows]);

  // 编辑面板关闭（返回工作流 / 保存完成）后刷新一次示例缩略图：
  // 面板里换了参考图或改了框时示例数量可能没变，只靠 examplesCount 触发不到。
  useEffect(() => {
    if (aiEditorWasOpen.current && !aiEditorOpenHere) {
      setGalleryRevision((current) => current + 1);
    }
    aiEditorWasOpen.current = aiEditorOpenHere;
  }, [aiEditorOpenHere]);

  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) {
      return;
    }
    if (open) {
      panel.expand();
    } else {
      panel.collapse();
    }
  }, [open, panelRef]);

  const beginRename = (label: string): void => {
    finished.current = false;
    setEditing({ label, value: label, error: null });
  };

  /**
   * 提交（回车 / 点别处都走这里）。
   *
   * 校验不过**不关输入框**：把原因留在原地接着改。"悄无声息地什么都不做"
   * 是最难用的一种交互 —— 用户只会觉得改名没生效。
   */
  const submitRename = (label: string, value: string): void => {
    const error = checkRecognizerName(value, {
      current: label,
      existing: recognizers.map((item) => item.label),
    });
    if (error) {
      setEditing({ label, value, error });
      return;
    }
    finished.current = true;
    setEditing(null);
    const name = trimRecognizerName(value);
    if (name !== label) {
      // 真正的改名交给引擎：它会连引用一起改（前端只做即时校验）
      void rename(deviceId, label, name);
    }
  };

  /** 每行/每个磁贴共用的派生状态（列表与 Content Browser 缩略图两种视图共用）。 */
  const itemView = (item: RecognizerView) => {
    const editingThis = editing?.label === item.label;
    const enabled = item.enabled !== false;
    const togglePending = toggling.has(`${workflowRoot}:${deviceId}:${item.label}`);
    const pass = enabled && item.score >= item.threshold;
    const usage = collectRecognizerUsage(graph, item.label);
    const blocked = usage.total > 0;
    const usageText = describeRecognizerUsage(usage);
    const jumpTargets = [
      ...usage.flowSteps.map((step) => ({
        id: step.id,
        label: `模块 · ${step.label}（${step.id}）`,
      })),
      ...usage.nodes.map((node) => ({
        id: node.id,
        label: `界面 · ${nodeRef(node)}`,
      })),
    ];
    const jumpToNextTarget = (): void => {
      if (jumpTargets.length === 0) {
        return;
      }
      const currentIdx = jumpTargets.findIndex((target) => target.id === selectedNodeId);
      const nextTarget =
        currentIdx >= 0 ? jumpTargets[(currentIdx + 1) % jumpTargets.length] : jumpTargets[0];
      if (nextTarget) {
        focusNode(nextTarget.id);
      }
    };
    return {
      editingThis,
      enabled,
      togglePending,
      pass,
      usage,
      blocked,
      usageText,
      jumpTargets,
      jumpToNextTarget,
    };
  };

  const renderRecognizerRow = (item: RecognizerView): ReactNode => {
    const {
      editingThis,
      enabled,
      togglePending,
      pass,
      usage,
      blocked,
      usageText,
      jumpTargets,
      jumpToNextTarget,
    } = itemView(item);
    return (
      <div key={item.label} className="border-b border-line/60 px-2 py-1 hover:bg-raised">
        <div className="flex h-[30px] items-center gap-2">
          {item.type === 'template' && item.template ? (
            <TemplateThumb label={item.label} />
          ) : item.type === 'ocr' && item.template ? (
            // OCR 也存一块证据截图（spec.template）：给用户看它读的是哪一块，
            // 右下角小图标标明"文字识别"，别和图像模板混在一起
            <span className="relative inline-flex shrink-0" title={`OCR 识别器：读「${item.text ?? ''}」`}>
              <TemplateThumb label={item.label} />
              <ScanText className="absolute -right-0.5 -bottom-0.5 size-3 rounded-[2px] bg-panel p-[1px] text-brand" />
            </span>
          ) : (
            <span
              className="flex size-[26px] shrink-0 items-center justify-center rounded-sm border border-line bg-raised"
              title={
                item.type === 'color'
                  ? '颜色识别器（纯色区域自动降级）'
                  : item.type === 'ocr'
                    ? `OCR 识别器：读「${item.text ?? ''}」`
                    : item.type === 'yolo'
                      ? `AI 识别器：${(item.classes ?? []).join(' / ')}`
                      : '识别器'
              }
            >
              {item.type === 'ocr' ? (
                <ScanText className="size-3.5 text-brand" />
              ) : item.type === 'yolo' ? (
                <Sparkles className="size-3.5 text-brand" />
              ) : null}
            </span>
          )}
          <StatusDot
            tone={
              !enabled
                ? 'idle'
                : item.state === 'confirmed'
                  ? 'confirmed'
                  : item.state === 'pending'
                    ? 'pending'
                    : 'idle'
            }
          />
          {editingThis ? (
            <input
              autoFocus
              data-testid="recognizer-name-input"
              value={editing!.value}
              aria-label={`${item.label} 改名`}
              aria-invalid={Boolean(editing!.error)}
              title={editing!.error ?? '回车保存 · Esc 取消'}
              onFocus={(event) => event.currentTarget.select()}
              onChange={(event) => setEditing({ label: item.label, value: event.target.value, error: null })}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  submitRename(item.label, editing!.value);
                } else if (event.key === 'Escape') {
                  finished.current = true;
                  setEditing(null);
                }
              }}
              onBlur={() => {
                if (finished.current) {
                  finished.current = false;
                  return;
                }
                submitRename(item.label, editing!.value);
              }}
              className={cn(
                'h-[20px] w-28 shrink-0 rounded-sm border bg-canvas px-1 text-body text-fg outline-none',
                editing!.error ? 'border-failed' : 'border-brand',
              )}
            />
          ) : (
            <button
              type="button"
              data-testid="recognizer-name"
              title="双击改名（引用它的节点/边会一起改）"
              onDoubleClick={() => beginRename(item.label)}
              className="w-28 shrink-0 truncate text-left text-body hover:text-brand"
            >
              {item.label}
            </button>
          )}
          <span className={cn('shrink-0 text-body', pass ? 'text-confirmed' : 'text-dim')}>
            {enabled ? item.score.toFixed(2) : '—'}
          </span>
          <span className="shrink-0 text-badge text-faint">
            {!enabled
              ? '已关闭'
              : item.state === 'confirmed'
                ? '稳定'
                : item.state === 'pending'
                  ? '待确认'
                  : '未命中'}
          </span>
          {editingThis && editing!.error ? (
            <span
              className="min-w-0 flex-1 truncate text-right text-badge text-failed"
              title={editing!.error}
            >
              {editing!.error}
            </span>
          ) : (
            <span className="flex-1" />
          )}
          <div className="group relative inline-flex shrink-0">
            <button
              type="button"
              data-testid="recognizer-usage-badge"
              disabled={jumpTargets.length === 0}
              title={jumpTargets.length > 0 ? `${usageText}（点击定位到对应模块）` : usageText}
              aria-label={usageText}
              onClick={jumpToNextTarget}
              className={cn(
                'inline-flex h-5 shrink-0 items-center gap-0.5 rounded-sm border px-1 text-[10px]',
                blocked
                  ? 'cursor-pointer border-pending/40 bg-pending/10 text-pending hover:border-pending hover:bg-pending/20'
                  : 'cursor-default border-line text-faint',
              )}
            >
              <Link2 className="size-2.5 shrink-0" strokeWidth={2} />
              <span>{usage.total > 0 ? usage.total : '0'}</span>
            </button>
            <div role="tooltip" className=" absolute right-0 bottom-full z-30 hidden pb-1 group-hover:block">
              <div className="w-max max-w-[260px] rounded-sm border border-line bg-panel px-2 py-1.5 text-left text-[11px] leading-snug whitespace-normal text-fg shadow-md">
                {jumpTargets.length > 0 ? (
                  <div className="flex flex-col gap-0.5">
                    <div className="text-[10px] text-faint">正在被引用（点击跳转）：</div>
                    {jumpTargets.map((target) => (
                      <button
                        key={target.id}
                        type="button"
                        data-testid="recognizer-usage-target"
                        onClick={() => focusNode(target.id)}
                        className={cn(
                          'truncate rounded-sm px-1 py-0.5 text-left hover:bg-raised hover:text-brand',
                          selectedNodeId === target.id && 'bg-active text-brand',
                        )}
                      >
                        {target.label}
                      </button>
                    ))}
                    {usage.edges.map((edge) => (
                      <div key={edge.id} className="px-1 py-0.5 text-dim">
                        {edge.id}（{edge.reasons.join(' + ')}）
                      </div>
                    ))}
                  </div>
                ) : (
                  <span className="text-faint">{usageText}</span>
                )}
              </div>
            </div>
          </div>
          {item.type === 'yolo' ? (
            <button
              type="button"
              data-testid="recognizer-edit"
              aria-label={`编辑 ${item.label}`}
              aria-pressed={aiEditorOpenHere && aiEditor?.label === item.label}
              title="在中间编辑器编辑示例 / 阈值 / 分辨率 / 分块"
              onClick={() => openAiRecognizerEditor(deviceId, item.label)}
              className="inline-flex size-5 shrink-0 items-center justify-center rounded-sm text-brand hover:bg-raised"
            >
              <Pencil className="size-3" strokeWidth={2} />
            </button>
          ) : null}
          <button
            type="button"
            data-testid="recognizer-power"
            role="switch"
            aria-checked={enabled}
            aria-busy={togglePending}
            aria-label={`${item.label} 参与识别`}
            title={enabled ? '关闭识别：不再命中，保留素材和引用' : '开启识别：恢复参与命中判断'}
            disabled={togglePending}
            onClick={() => void toggleRecognizer(item)}
            className={cn(
              'inline-flex size-6 shrink-0 items-center justify-center rounded-sm hover:bg-raised disabled:opacity-40',
              enabled ? 'text-brand hover:text-fg' : 'text-faint hover:text-brand',
            )}
          >
            {togglePending ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <Power className="size-3.5" strokeWidth={1.75} />
            )}
          </button>
          <button
            type="button"
            data-testid="recognizer-remove"
            disabled={blocked}
            aria-label={`删除 ${item.label}`}
            title={
              blocked
                ? `删不掉：${usageText}。先到工作流里把这些引用去掉（节点的进入条件 / 边的判断条件 / 动作目标）`
                : `删除 ${item.label}（模板文件一起删）`
            }
            onClick={() => {
              void removeRecognizer(deviceId, item.label);
            }}
            className={cn(
              'inline-flex size-5 shrink-0 items-center justify-center rounded-sm',
              blocked ? 'cursor-not-allowed text-faint opacity-50' : 'text-failed hover:bg-raised',
            )}
          >
            <Trash2 className="size-3" strokeWidth={2} />
          </button>
        </div>
        {item.type === 'yolo' ? (
          <YoloExampleGallery
            deviceId={deviceId}
            label={item.label}
            examplesCount={item.examplesCount}
            revision={`${workflowRoot}:${galleryRevision}`}
          />
        ) : null}
      </div>
    );
  };

  /** UE Content Browser 式缩略图磁贴：同一套数据/动作，换一种浏览方式。 */
  const renderRecognizerTile = (item: RecognizerView): ReactNode => {
    const { editingThis, enabled, togglePending, pass, blocked, usageText } = itemView(item);
    const stateLabel = !enabled
      ? '已关闭'
      : item.state === 'confirmed'
        ? '稳定'
        : item.state === 'pending'
          ? '待确认'
          : '未命中';
    const thumb =
      item.type === 'template' && item.template ? (
        <TemplateThumb label={item.label} />
      ) : item.type === 'ocr' && item.template ? (
        <span className="relative inline-flex shrink-0" title={`OCR 识别器：读「${item.text ?? ''}」`}>
          <TemplateThumb label={item.label} />
          <ScanText className="absolute -right-0.5 -bottom-0.5 size-3 rounded-[2px] bg-panel p-[1px] text-brand" />
        </span>
      ) : item.type === 'yolo' ? (
        <YoloExampleGallery
          deviceId={deviceId}
          label={item.label}
          examplesCount={item.examplesCount}
          revision={`${workflowRoot}:${galleryRevision}`}
          presentation="tile"
          tileSize={36}
          classes={item.classes}
        />
      ) : (
        <span
          className="flex size-10 items-center justify-center rounded-sm border border-line bg-raised"
          title={item.type === 'ocr' ? `OCR 识别器：读「${item.text ?? ''}」` : '颜色识别器'}
        >
          {item.type === 'ocr' ? <ScanText className="size-4 text-brand" /> : null}
        </span>
      );
    return (
      <div
        key={item.label}
        data-testid={`material-tile-${item.label}`}
        className="group flex w-full min-w-0 flex-col gap-0.5 rounded-sm border border-line bg-panel p-1 hover:border-brand/50 hover:bg-raised/40"
      >
        <div className="relative flex h-10 items-center justify-center overflow-hidden rounded-sm bg-canvas">
          {thumb}
          <span className="absolute top-1 left-1">
            <StatusDot
              tone={
                !enabled
                  ? 'idle'
                  : item.state === 'confirmed'
                    ? 'confirmed'
                    : item.state === 'pending'
                      ? 'pending'
                      : 'idle'
              }
            />
          </span>
          <span
            className={cn(
              'absolute top-1 right-1 rounded-sm bg-panel/80 px-0.5 text-[10px] tabular-nums',
              pass ? 'text-confirmed' : 'text-dim',
            )}
          >
            {enabled ? item.score.toFixed(2) : '—'}
          </span>
        </div>
        {editingThis ? (
          <input
            autoFocus
            data-testid="recognizer-name-input"
            value={editing?.value ?? ''}
            aria-label={`${item.label} 改名`}
            aria-invalid={Boolean(editing?.error)}
            title={editing?.error ?? '回车保存 · Esc 取消'}
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => setEditing({ label: item.label, value: event.target.value, error: null })}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                submitRename(item.label, editing?.value ?? '');
              } else if (event.key === 'Escape') {
                finished.current = true;
                setEditing(null);
              }
            }}
            onBlur={() => {
              if (finished.current) {
                finished.current = false;
                return;
              }
              submitRename(item.label, editing?.value ?? '');
            }}
            className={cn(
              'h-5 w-full rounded-sm border bg-canvas px-1 text-[11px] text-fg outline-none',
              editing?.error ? 'border-failed' : 'border-brand',
            )}
          />
        ) : (
          <button
            type="button"
            data-testid="recognizer-name"
            title="双击改名（引用它的节点/边会一起改）"
            onDoubleClick={() => beginRename(item.label)}
            className="w-full truncate text-left text-[11px] text-fg hover:text-brand"
          >
            {item.label}
          </button>
        )}
        <div className="flex items-center justify-between gap-0.5">
          <span className="min-w-0 truncate text-[10px] text-faint" title={usageText}>
            {stateLabel}
          </span>
          <span className="flex shrink-0 items-center">
            {item.type === 'yolo' ? (
              <button
                type="button"
                data-testid="recognizer-edit"
                aria-label={`编辑 ${item.label}`}
                aria-pressed={aiEditorOpenHere && aiEditor?.label === item.label}
                title="在中间编辑器编辑示例 / 阈值 / 分辨率 / 分块"
                onClick={() => openAiRecognizerEditor(deviceId, item.label)}
                className="inline-flex size-5 items-center justify-center rounded-sm text-brand hover:bg-raised"
              >
                <Pencil className="size-3" strokeWidth={2} />
              </button>
            ) : null}
            <button
              type="button"
              data-testid="recognizer-power"
              role="switch"
              aria-checked={enabled}
              aria-busy={togglePending}
              aria-label={`${item.label} 参与识别`}
              title={enabled ? '关闭识别：不再命中，保留素材和引用' : '开启识别：恢复参与命中判断'}
              disabled={togglePending}
              onClick={() => void toggleRecognizer(item)}
              className={cn(
                'inline-flex size-5 items-center justify-center rounded-sm hover:bg-raised disabled:opacity-40',
                enabled ? 'text-brand hover:text-fg' : 'text-faint hover:text-brand',
              )}
            >
              {togglePending ? (
                <Loader2 className="size-3 animate-spin" />
              ) : (
                <Power className="size-3" strokeWidth={1.75} />
              )}
            </button>
            <button
              type="button"
              data-testid="recognizer-remove"
              disabled={blocked}
              aria-label={`删除 ${item.label}`}
              title={blocked ? `删不掉：${usageText}` : `删除 ${item.label}`}
              onClick={() => {
                void removeRecognizer(deviceId, item.label);
              }}
              className={cn(
                'inline-flex size-5 items-center justify-center rounded-sm',
                blocked ? 'cursor-not-allowed text-faint opacity-50' : 'text-failed hover:bg-raised',
              )}
            >
              <Trash2 className="size-3" strokeWidth={2} />
            </button>
          </span>
        </div>
        {editingThis && editing?.error ? (
          <span className="truncate text-[10px] text-failed" title={editing.error}>
            {editing.error}
          </span>
        ) : null}
      </div>
    );
  };

  return (
    // 高度由上方分隔线决定；列表自己滚动（素材一多，撑开会把画面挤没）
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-panel">
      <div className="flex min-h-7 shrink-0 flex-wrap items-center gap-x-2 gap-y-0.5 px-2 py-0.5 text-badge text-faint">
        {embedded ? null : (
          <button
            type="button"
            data-testid="material-toggle"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            title={
              open ? '收起素材区（画面更高；也可以把上面的横线拖到底）' : '展开素材区（缩略图 · 分数 · 改名）'
            }
            className="flex h-5 items-center gap-1 rounded-sm px-1 text-dim hover:bg-raised hover:text-fg"
          >
            {open ? <ChevronDown className="size-3" /> : <ChevronUp className="size-3" />}
            素材区
          </button>
        )}
        {open ? (
          <label className="flex min-w-[6rem] flex-1 items-center gap-0.5 rounded-sm border border-line bg-canvas px-1">
            <Search className="size-3 shrink-0 text-faint" strokeWidth={2} />
            <input
              data-testid="material-search"
              value={query}
              spellCheck={false}
              aria-label="搜索素材"
              title="按名字搜索：支持拼音、拆词、模糊相近"
              placeholder="搜索"
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.stopPropagation();
                  setQuery('');
                  event.currentTarget.blur();
                }
              }}
              className="h-[18px] min-w-0 flex-1 bg-transparent text-badge text-fg outline-none placeholder:text-faint"
            />
            {searchActive ? (
              <button
                type="button"
                data-testid="material-search-clear"
                title="清除搜索"
                aria-label="清除搜索"
                onClick={() => setQuery('')}
                className="flex size-3.5 shrink-0 items-center justify-center rounded-sm text-faint hover:text-fg"
              >
                <X className="size-2.5" strokeWidth={2} />
              </button>
            ) : null}
          </label>
        ) : (
          <span className="flex-1" />
        )}
        {open ? (
          <span className="flex shrink-0 items-center overflow-hidden rounded-sm border border-line">
            {(
              [
                ['all', `全部 ${recognizers.length}`],
                ['hit', `命中 ${hits.length}`],
              ] as const
            ).map(([id, text]) => (
              <button
                key={id}
                type="button"
                data-testid={`material-filter-${id}`}
                aria-pressed={filter === id}
                title={id === 'hit' ? '只看这一帧命中的（待确认 + 稳定）' : '显示全部素材'}
                onClick={() => setFilter(id)}
                className={cn('h-[18px] px-1.5', filter === id ? 'bg-active text-fg' : 'hover:text-fg')}
              >
                {text}
              </button>
            ))}
          </span>
        ) : (
          <span data-testid="material-hit-summary" className={hits.length > 0 ? 'text-confirmed' : undefined}>
            命中 {hits.length}
          </span>
        )}
        <button
          type="button"
          data-testid="material-ai-recognizer"
          aria-pressed={aiEditorOpenHere}
          disabled={!deviceConnected}
          title={
            !deviceConnected
              ? '先连接设备再新建 AI 识别器'
              : aiEditorOpenHere
                ? '中间编辑器正在新建 AI 识别器：框一个示例，找同类目标'
                : '在中间编辑器新建 AI 识别器：框一个示例，找同类目标'
          }
          onClick={() => openAiRecognizerEditor(deviceId, null)}
          className={cn(
            'flex h-[18px] shrink-0 items-center gap-0.5 rounded-sm border px-1',
            aiEditorOpenHere
              ? 'border-brand/60 bg-active text-brand'
              : 'border-line text-dim hover:border-brand/50 hover:text-fg',
            !deviceConnected && 'cursor-not-allowed opacity-40',
          )}
        >
          <Sparkles className="size-3" strokeWidth={1.75} />
          AI 识别
        </button>
        <RecordTools deviceId={deviceId} />
      </div>
      {open ? (
        <div className="min-h-0 flex-1 overflow-auto">
          {(
            [
              { id: 'ai', label: 'AI', items: aiRows },
              { id: 'template', label: '模板', items: templateRows },
              { id: 'text', label: '文字', items: textRows },
            ] as const
          ).map((group) => {
            const collapsed = collapsedGroups[group.id];
            return (
              <section
                key={group.id}
                data-testid={`material-group-${group.id}`}
                aria-label={`${group.label}素材`}
              >
                <button
                  type="button"
                  data-testid={`material-group-toggle-${group.id}`}
                  aria-expanded={!collapsed}
                  aria-controls={`material-group-${group.id}-content`}
                  onClick={() =>
                    setCollapsedGroups((current) => ({ ...current, [group.id]: !current[group.id] }))
                  }
                  className="flex h-7 w-full items-center gap-1.5 border-b border-line/60 px-2 text-left text-badge font-medium text-dim hover:bg-raised hover:text-fg focus-visible:outline-1 focus-visible:outline-brand"
                >
                  <ChevronDown
                    aria-hidden="true"
                    className={cn('size-3 shrink-0', collapsed && '-rotate-90')}
                  />
                  <span>{group.label}</span>
                  <span className="text-faint tabular-nums">{group.items.length}</span>
                </button>
                {!collapsed ? (
                  <div id={`material-group-${group.id}-content`}>
                    {variant === 'grid' ? (
                      <div
                        data-testid={`material-grid-${group.id}`}
                        className="grid grid-cols-[repeat(auto-fill,minmax(80px,96px))] gap-1 p-1"
                      >
                        {group.items.map(renderRecognizerTile)}
                      </div>
                    ) : (
                      group.items.map(renderRecognizerRow)
                    )}
                    {group.items.length === 0 && rows.length > 0 ? (
                      <p className="px-6 py-2 text-badge text-faint">
                        {searchActive || filter === 'hit' ? '没有符合筛选的素材' : `暂无${group.label}素材`}
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </section>
            );
          })}
          {recognizers.length === 0 && (
            <div className="px-2 py-3 text-badge text-faint">
              还没有素材 · 打开「框选」在画面上拖一个矩形录一个
            </div>
          )}
          {recognizers.length > 0 && rows.length === 0 && searchActive && (
            <div className="px-2 py-3 text-badge text-faint">没有与「{query.trim()}」相近的素材</div>
          )}
          {recognizers.length > 0 && rows.length === 0 && !searchActive && (
            <div className="px-2 py-3 text-badge text-faint">
              这一帧没有命中的素材 · 切到「全部」看全部 {recognizers.length} 个
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
