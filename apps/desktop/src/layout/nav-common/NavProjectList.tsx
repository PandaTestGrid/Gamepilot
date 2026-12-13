import { Folder, Plus, RefreshCw } from 'lucide-react';
import { DockPanelHeader } from '@/layout/docking/DockPanelChrome';
import { useEffect, useRef, useState } from 'react';
import { createNavProject, listNavProjects, type NavProject, type NavProjectKind } from '@/lib/rpc/nav-project';
import { messageOf } from '@/lib/errors';
import type { ProjectDocumentsState } from '@/stores/project-documents';
import type { StoreApi, UseBoundStore } from 'zustand';
import { NAV_BUTTON, NAV_FIELD } from './navigation-theme';
import { ICON } from '@/features/library/workspace/constants';
import { PROJECT_LIST_ADD, PROJECT_LIST_BODY, PROJECT_LIST_HEADER, PROJECT_LIST_ROW } from '@/layout/shell/project-list-style';

export interface NavProjectListProps {
  /** Project-document store of the workspace family this list opens documents for. */
  readonly store: UseBoundStore<StoreApi<ProjectDocumentsState>>;
  /** Which project registry the list shows and creates into. */
  readonly kind: NavProjectKind;
  /** Workspace name shown in the header and used in accessible names, e.g. 地图 / 目标跟随. */
  readonly title: string;
  /** Called after selection succeeds, so the shell can reveal the central editor. */
  readonly onSelect?: (projectId: string) => void;
}

/** Project browser for the right sidebar; it owns no editor or device surface. */
export function NavProjectList({ store, kind, title, onSelect }: NavProjectListProps) {
  const projectId = store(state => state.projectId);
  const documentError = store(state => state.error);
  const noun = `${title}项目`;
  const [projects, setProjects] = useState<readonly NavProject[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const actionLock = useRef(false);
  const refresh = async () => {
    setLoading(true);
    try { setProjects((await listNavProjects(kind)).projects); setError(''); }
    catch (cause) { setError(messageOf(cause)); }
    finally { setLoading(false); }
  };
  useEffect(() => { void Promise.resolve().then(refresh); }, []);
  const select = async (id: string, name?: string) => {
    try {
      if (await store.getState().requestProject(id, name ?? projects.find(project => project.id === id)?.name)) { setError(''); onSelect?.(id); }
    } catch (cause) { setError(messageOf(cause)); }
  };
  const locked = loading;
  const create = async () => {
    if (actionLock.current || locked || !name.trim()) return;
    actionLock.current = true; setLoading(true);
    try {
      const { project } = await createNavProject(name.trim(), kind);
      setProjects(items => [...items, project]); setCreating(false); setName('');
      await select(project.id, project.name);
    } catch (cause) { setError(messageOf(cause)); }
    finally { actionLock.current = false; setLoading(false); }
  };
  return <section aria-label={noun} aria-busy={loading} className="flex h-full min-h-0 flex-1 flex-col bg-panel text-badge text-fg">
    <DockPanelHeader><header className={PROJECT_LIST_HEADER}>
      <span className="min-w-0 shrink-0 truncate whitespace-nowrap text-body text-fg">{title}</span>
      <span className="min-w-0 flex-1" />
      <button type="button" aria-label={`刷新${noun}`} title={`刷新${noun}`} disabled={locked} onClick={() => void refresh()} className={`${ICON} focus-visible:outline focus-visible:outline-1 focus-visible:outline-brand disabled:opacity-40`}><RefreshCw aria-hidden="true" className="size-3.5" strokeWidth={1.75} /></button>
      <button type="button" aria-label={`新建${noun}`} title={`新建${noun}`} disabled={locked} onClick={() => { setName(''); setCreating(true); }} className={PROJECT_LIST_ADD}><Plus aria-hidden="true" className="size-3" strokeWidth={1.75} />新建</button>
    </header></DockPanelHeader>
    {error || documentError ? <p role="alert" className="break-words px-2 py-1 text-failed">{error || documentError}</p> : null}
    {creating ? <form aria-label={`新建${noun}`} className="flex flex-col gap-2 border-b border-line p-2" onSubmit={event => { event.preventDefault(); void create(); }} onKeyDown={event => { if (event.key === 'Escape' && !loading) setCreating(false); }}>
      <input autoFocus aria-label="项目名称" value={name} maxLength={100} disabled={locked} className={`${NAV_FIELD} min-w-0 w-full`} onChange={event => setName(event.target.value)} />
      <div className="flex justify-end gap-1"><button type="button" className={NAV_BUTTON} disabled={loading} onClick={() => setCreating(false)}>取消</button><button type="submit" className={NAV_BUTTON} disabled={locked || !name.trim()}>确认新建</button></div>
    </form> : null}
    <nav aria-label={`${noun}列表`} className={PROJECT_LIST_BODY}>
      {projects.map(project => <button key={project.id} type="button" aria-current={project.id === projectId ? 'page' : undefined} disabled={locked} title={project.name} onClick={() => void select(project.id)} className={`${PROJECT_LIST_ROW} ${project.id === projectId ? 'bg-active' : ''}`}><Folder aria-hidden="true" className={`size-3.5 shrink-0 ${project.id === projectId ? 'text-brand' : 'text-faint'}`} strokeWidth={1.75} /><span className="min-w-0 flex-1 truncate">{project.name}</span></button>)}
    </nav>
  </section>;
}
