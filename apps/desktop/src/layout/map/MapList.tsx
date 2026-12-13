import { Map as MapIcon, Plus, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { DockPanelHeader } from '@/layout/docking/DockPanelChrome';
import { ICON } from '@/features/library/workspace/constants';
import { PROJECT_LIST_ADD, PROJECT_LIST_BODY, PROJECT_LIST_HEADER, PROJECT_LIST_ROW } from '@/layout/shell/project-list-style';
import { messageOf } from '@/lib/errors';
import { listNavMaps, type NavMapSummary } from '@/lib/rpc';
import { useMapDocumentsStore } from '@/stores/map-documents.store';

/** 右侧栏「地图」入口：所有地图；点一张打开，「新建」打开一张空白的新地图。 */
export function MapList() {
  const selectedId = useMapDocumentsStore(state => state.selectedId);
  const revision = useMapDocumentsStore(state => state.revision);
  const documentError = useMapDocumentsStore(state => state.error);
  const [maps, setMaps] = useState<readonly NavMapSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const refresh = useCallback(async () => {
    setLoading(true);
    try { setMaps((await listNavMaps()).maps); setError(''); }
    catch (cause) { setError(messageOf(cause)); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void Promise.resolve().then(refresh); }, [refresh, revision]);
  const open = (map: NavMapSummary) => useMapDocumentsStore.getState().openMap(map);
  return <section aria-label="地图" aria-busy={loading} className="flex h-full min-h-0 flex-1 flex-col bg-panel text-badge text-fg">
    <DockPanelHeader><header className={PROJECT_LIST_HEADER}>
      <span className="min-w-0 shrink-0 truncate whitespace-nowrap text-body text-fg">地图</span>
      <span className="min-w-0 flex-1" />
      <button type="button" aria-label="刷新地图" title="刷新地图" disabled={loading} onClick={() => void refresh()} className={`${ICON} focus-visible:outline focus-visible:outline-1 focus-visible:outline-brand disabled:opacity-40`}><RefreshCw aria-hidden="true" className="size-3.5" strokeWidth={1.75} /></button>
      <button type="button" aria-label="新建地图" title="新建地图" onClick={() => useMapDocumentsStore.getState().openDraft()} className={PROJECT_LIST_ADD}><Plus aria-hidden="true" className="size-3" strokeWidth={1.75} />新建</button>
    </header></DockPanelHeader>
    {error || documentError ? <p role="alert" className="break-words px-2 py-1 text-failed">{error || documentError}</p> : null}
    <nav aria-label="地图列表" className={PROJECT_LIST_BODY}>
      {maps.map(map => <button key={map.id} type="button" aria-current={map.id === selectedId ? 'page' : undefined} title={map.name} onClick={() => open(map)} className={`${PROJECT_LIST_ROW} ${map.id === selectedId ? 'bg-active' : ''}`}>
        <MapIcon aria-hidden="true" className={`size-3.5 shrink-0 ${map.id === selectedId ? 'text-brand' : 'text-faint'}`} strokeWidth={1.75} /><span className="min-w-0 flex-1 truncate">{map.name}</span>
      </button>)}
    </nav>
  </section>;
}
