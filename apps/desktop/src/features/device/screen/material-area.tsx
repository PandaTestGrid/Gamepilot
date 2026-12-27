/**
 * 底部素材区：识别器缩略图 + 分数/启停/改名/删除 + 使用关系跳转 + 搜索筛选 + 分组折叠。
 *
 * 实时识别分数只驱动这一块（ConnectedMaterialArea 用 selector 缓存快照），不带动画面栏外壳。
 */
import {
  ChevronDown,
  ChevronUp,
  Search,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { PanelImperativeHandle } from 'react-resizable-panels';
import { useShallow } from 'zustand/react/shallow';
import { shallow } from 'zustand/shallow';

import { MaterialHeaderActions } from '@/features/device/screen/MaterialHeaderActions';
import { searchMaterials } from '@/lib/material-search';
import { collectRecognizerUsage, describeRecognizerUsage } from '@/lib/recognizer/recognizer-usage';
import { cn } from '@/lib/utils';
import { graphForDevice, useGraphStore } from '@/stores/graph.store';
import { useUiStore } from '@/stores/ui.store';
import type { RecognizerView } from '@/types';
import type { MaterialItemProps } from './materials/MaterialItemControls';
import { MaterialRow } from './materials/MaterialRow';
import { MaterialTile } from './materials/MaterialTile';
import { materialItemState } from './materials/material-item-state';
import { useMaterialItemActions } from './materials/use-material-item-actions';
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
  const { actionsFor, workflowRoot, isToggling } = useMaterialItemActions(deviceId, recognizers);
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
  const [query, setQuery] = useState('');
  const [galleryRevision, setGalleryRevision] = useState(0);
  const [collapsedGroups, setCollapsedGroups] = useState({ ai: false, template: false, text: false });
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

  const materialProps = (item: RecognizerView): MaterialItemProps => ({
    item,
    deviceId,
    galleryRevision: `${workflowRoot}:${galleryRevision}`,
    state: materialItemState(item, graph, isToggling(item.label)),
    actions: actionsFor(item, aiEditorOpenHere && aiEditor?.label === item.label),
  });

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
        {open ? <MaterialHeaderActions deviceId={deviceId} /> : null}
      </div>
      {open ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-auto">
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
                        {group.items.map((item) => <MaterialTile key={item.label} {...materialProps(item)} />)}
                      </div>
                    ) : (
                      group.items.map((item) => (
                        <MaterialRow key={item.label} {...materialProps(item)} selectedNodeId={selectedNodeId} focusNode={focusNode} />
                      ))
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
          {recognizers.length > 0 && rows.length === 0 && searchActive && (
            <div className="px-2 py-3 text-badge text-faint">没有与「{query.trim()}」相近的素材</div>
          )}
          {recognizers.length > 0 && rows.length === 0 && !searchActive && (
            <div className="px-2 py-3 text-badge text-faint">
              这一帧没有命中的素材 · 切到「全部」看全部 {recognizers.length} 个
            </div>
          )}
          {recognizers.length === 0 && (
            <div data-testid="material-empty-hint" className="mt-auto px-2 py-3 text-badge text-faint">
              还没有素材 · 打开「框选」在画面上拖一个矩形录一个
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
