import { lazy, Suspense, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { Blocks, ChevronDown, ChevronUp, Crosshair, FolderTree, GraduationCap, GripVertical, Images, Map as MapIcon, type LucideIcon } from 'lucide-react';
import { useSidebarViewStore, type SidebarView } from '@/stores/sidebar-view.store';
const TrainingProjects = lazy(() => import('../training/TrainingProjectList').then((module) => ({ default: module.TrainingProjectList })));
const TargetFollowProjects = lazy(() => import('../target-follow/TargetFollowProjectList').then((module) => ({ default: module.TargetFollowProjectList })));
const MapList = lazy(() => import('../map/MapList').then((module) => ({ default: module.MapList })));
import { WorkspaceLibraryPane } from '@/features/library/WorkspaceLibraryPane';
import { ContentBrowserPane } from './ContentBrowserPane';
import { ExtensionManagerPane } from '@/features/extensions/ExtensionManagerPane';
import { useExtensionManager } from '@/features/extensions/extension-manager.store';

const VIEW_META: Readonly<Record<SidebarView, { readonly label: string; readonly icon: LucideIcon }>> = {
  workspace: { label: '工作区', icon: FolderTree },
  materials: { label: '素材', icon: Images },
  extensions: { label: '扩展', icon: Blocks },
  training: { label: '模型训练', icon: GraduationCap },
  'target-follow': { label: '目标跟随', icon: Crosshair },
  map: { label: '地图', icon: MapIcon },
};
const DRAG_START_DISTANCE = 5;

export function RightSidebar(): ReactNode {
  const extensions = useExtensionManager((state) => state.open);
  const view = useSidebarViewStore((state) => state.view);
  const order = useSidebarViewStore((state) => state.order);
  const moveView = useSidebarViewStore((state) => state.moveView);
  const current = extensions ? 'extensions' : view;
  const [expanded, setExpanded] = useState(false);
  const [dragId, setDragId] = useState<SidebarView | null>(null);
  const [dropHint, setDropHint] = useState<{ id: SidebarView; after: boolean } | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const rows = useRef(new Map<SidebarView, HTMLButtonElement>());
  const suppressClick = useRef(false);
  useEffect(() => {
    if (!expanded) return;
    list.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
    const outside = (event: PointerEvent): void => {
      if (!list.current?.contains(event.target as Node) && !toggle.current?.contains(event.target as Node)) setExpanded(false);
    };
    const escape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') { event.preventDefault(); setExpanded(false); toggle.current?.focus(); }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape); };
  }, [expanded]);
  const views = order.map((id) => ({ id, ...VIEW_META[id], active: current === id }));
  const select = (id: SidebarView): void => {
    if (id === 'extensions') useExtensionManager.getState().show('right');
    else useExtensionManager.getState().hide();
    useSidebarViewStore.getState().select(id);
    setExpanded(false);
    document.getElementById(`right-tab-${id}`)?.focus();
  };
  /** 指针所在的列表行：落在行上半区插到它前面，下半区插到它后面。 */
  const targetAt = (clientY: number, dragged: SidebarView): { id: SidebarView; after: boolean } | null => {
    let last: SidebarView | null = null;
    for (const id of order) {
      if (id === dragged) continue;
      const element = rows.current.get(id);
      if (!element) continue;
      const rect = element.getBoundingClientRect();
      if (rect.height <= 0) continue;
      if (clientY < rect.top) return { id, after: false };
      if (clientY <= rect.bottom) return { id, after: clientY > rect.top + rect.height / 2 };
      last = id;
    }
    return last ? { id: last, after: true } : null;
  };
  const beginDrag = (event: ReactPointerEvent<HTMLButtonElement>, id: SidebarView): void => {
    if (event.button !== 0) return;
    const startX = event.clientX;
    const startY = event.clientY;
    let active = false;
    const move = (moveEvent: PointerEvent): void => {
      if (!active) {
        if (Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) < DRAG_START_DISTANCE) return;
        active = true;
        setDragId(id);
      }
      moveEvent.preventDefault();
      const next = targetAt(moveEvent.clientY, id);
      setDropHint((previous) => (previous?.id === next?.id && previous?.after === next?.after ? previous : next));
    };
    const cleanup = (): void => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', cancel);
    };
    const finish = (upEvent: PointerEvent): void => {
      cleanup();
      if (!active) return;
      suppressClick.current = true;
      window.setTimeout(() => { suppressClick.current = false; }, 0);
      const next = targetAt(upEvent.clientY, id);
      if (next) moveView(id, next.id, next.after);
      setDragId(null);
      setDropHint(null);
    };
    const cancel = (): void => {
      cleanup();
      setDragId(null);
      setDropHint(null);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', cancel);
  };
  return <div className="relative flex h-full min-h-0 flex-col">
    <div role="tablist" aria-label="右侧面板" className="flex h-9 shrink-0 items-center gap-1 border-b border-line px-2">
      {views.map(({ id, label, icon: Icon, active }) => <button key={id} id={`right-tab-${id}`} type="button" role="tab" aria-label={label} title={label}
        aria-selected={active} aria-controls="right-panel-content" tabIndex={active ? 0 : -1}
        onClick={() => select(id)} onKeyDown={(event) => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          const index = Math.max(0, order.indexOf(current));
          const next = event.key === 'Home' ? order[0]! : event.key === 'End' ? order[order.length - 1]! : order[(index + (event.key === 'ArrowLeft' ? -1 : 1) + order.length) % order.length]!;
          select(next);
          document.getElementById(`right-tab-${next}`)?.focus();
        }}
        className={`flex size-7 items-center justify-center rounded-sm focus-visible:outline focus-visible:outline-1 focus-visible:outline-brand ${active ? 'bg-active text-brand' : 'text-dim hover:bg-raised hover:text-fg'}`}>
        <Icon className="size-4" strokeWidth={1.75} />
      </button>)}
      <span className="flex-1" />
      <button ref={toggle} type="button" aria-label={expanded ? '收起面板列表' : '展开面板列表'} title={expanded ? '收起面板列表' : '展开面板列表'}
        aria-expanded={expanded} aria-controls="right-panel-list" onClick={() => setExpanded(!expanded)}
        className="flex size-7 items-center justify-center rounded-sm text-dim hover:bg-raised hover:text-fg focus-visible:outline focus-visible:outline-1 focus-visible:outline-brand">
        {expanded ? <ChevronUp className="size-4" strokeWidth={1.75} /> : <ChevronDown className="size-4" strokeWidth={1.75} />}
      </button>
    </div>
    {expanded && <div ref={list} id="right-panel-list" aria-label="面板列表" className="absolute inset-x-1 top-9 z-50 max-h-[calc(100%-36px)] overflow-y-auto rounded-sm border border-line bg-panel py-1 shadow-lg">
      {views.map(({ id, label, icon: Icon, active }) => <button key={id} type="button" aria-pressed={active}
        ref={(element) => { if (element) rows.current.set(id, element); else rows.current.delete(id); }}
        onPointerDown={(event) => beginDrag(event, id)}
        onClick={() => { if (suppressClick.current) { suppressClick.current = false; return; } select(id); }}
        style={dragId && dragId !== id && dropHint?.id === id
          ? { boxShadow: dropHint.after ? 'inset 0 -2px 0 0 var(--color-brand)' : 'inset 0 2px 0 0 var(--color-brand)' }
          : undefined}
        className={`flex h-8 w-full touch-none items-center gap-2 px-3 text-body select-none focus-visible:outline focus-visible:outline-1 focus-visible:outline-brand ${active ? 'bg-active text-fg' : 'text-dim hover:bg-raised hover:text-fg'} ${dragId === id ? 'cursor-grabbing opacity-60' : 'cursor-grab'}`}>
        <Icon className="size-4 shrink-0" strokeWidth={1.75} /><span className="min-w-0 flex-1 truncate text-left">{label}</span>
        <GripVertical className="size-3.5 shrink-0 text-faint" aria-hidden="true" />
      </button>)}
    </div>}
    <div id="right-panel-content" role="tabpanel" aria-labelledby={`right-tab-${current}`} className="min-h-0 flex-1">
      <Suspense fallback={null}>
        {current === 'extensions' ? <ExtensionManagerPane /> : current === 'training' ? <TrainingProjects /> : current === 'target-follow' ? <TargetFollowProjects /> : current === 'map' ? <MapList /> : current === 'materials' ? <ContentBrowserPane /> : <WorkspaceLibraryPane />}
      </Suspense>
    </div>
  </div>;
}
