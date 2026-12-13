import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { Blocks, ChevronDown, ChevronUp, Crosshair, FolderTree, GraduationCap, Map as MapIcon } from 'lucide-react';
import { useSidebarViewStore } from '@/stores/sidebar-view.store';
const TrainingProjects = lazy(() => import('../training/TrainingProjectList').then((module) => ({ default: module.TrainingProjectList })));
const TargetFollowProjects = lazy(() => import('../target-follow/TargetFollowProjectList').then((module) => ({ default: module.TargetFollowProjectList })));
const MapList = lazy(() => import('../map/MapList').then((module) => ({ default: module.MapList })));
import { WorkspaceLibraryPane } from '@/features/library/WorkspaceLibraryPane';
import { ExtensionManagerPane } from '@/features/extensions/ExtensionManagerPane';
import { useExtensionManager } from '@/features/extensions/extension-manager.store';

export function RightSidebar(): ReactNode {
  const extensions = useExtensionManager((state) => state.open);
  const view = useSidebarViewStore((state) => state.view);
  const current = extensions ? 'extensions' : view;
  const ids = ['workspace', 'extensions', 'training', 'target-follow', 'map'] as const;
  const [expanded, setExpanded] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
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
  const views = [
    { id: 'workspace', label: '工作区', icon: FolderTree, active: current === 'workspace' },
    { id: 'extensions', label: '扩展', icon: Blocks, active: current === 'extensions' },
    { id: 'training', label: '模型训练', icon: GraduationCap, active: current === 'training' },
    { id: 'target-follow', label: '目标跟随', icon: Crosshair, active: current === 'target-follow' },
    { id: 'map', label: '地图', icon: MapIcon, active: current === 'map' },
  ] as const;
  const select = (id: typeof ids[number]): void => {
    if (id === 'extensions') useExtensionManager.getState().show('right');
    else useExtensionManager.getState().hide();
    useSidebarViewStore.getState().select(id);
    setExpanded(false);
    document.getElementById(`right-tab-${id}`)?.focus();
  };
  return <div className="relative flex h-full min-h-0 flex-col">
    <div role="tablist" aria-label="右侧面板" className="flex h-9 shrink-0 items-center gap-1 border-b border-line px-2">
      {views.map(({ id, label, icon: Icon, active }) => <button key={id} id={`right-tab-${id}`} type="button" role="tab" aria-label={label} title={label}
        aria-selected={active} aria-controls="right-panel-content" tabIndex={active ? 0 : -1}
        onClick={() => select(id)} onKeyDown={(event) => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          const index = ids.indexOf(current);
          const next = event.key === 'Home' ? ids[0] : event.key === 'End' ? ids[ids.length - 1]! : ids[(index + (event.key === 'ArrowLeft' ? -1 : 1) + ids.length) % ids.length]!;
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
      {views.map(({ id, label, icon: Icon, active }) => <button key={id} type="button" aria-pressed={active} onClick={() => select(id)}
        className={`flex h-8 w-full items-center gap-2 px-3 text-body focus-visible:outline focus-visible:outline-1 focus-visible:outline-brand ${active ? 'bg-active text-fg' : 'text-dim hover:bg-raised hover:text-fg'}`}>
        <Icon className="size-4" strokeWidth={1.75} />{label}
      </button>)}
    </div>}
    <div id="right-panel-content" role="tabpanel" aria-labelledby={`right-tab-${current}`} className="min-h-0 flex-1">
      <Suspense fallback={null}>
        {current === 'extensions' ? <ExtensionManagerPane /> : current === 'training' ? <TrainingProjects /> : current === 'target-follow' ? <TargetFollowProjects /> : current === 'map' ? <MapList /> : <WorkspaceLibraryPane />}
      </Suspense>
    </div>
  </div>;
}
