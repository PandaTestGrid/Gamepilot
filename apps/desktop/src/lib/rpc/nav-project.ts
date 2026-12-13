import { rpc } from './transport';
export interface NavProject { readonly id: string; readonly name: string; }
/** 地图项目拥有地图；目标跟随项目是各自独立的一份清单。 */
export type NavProjectKind = 'map' | 'target-follow';
export const listNavProjects = (kind: NavProjectKind = 'map'): Promise<{ readonly projects: readonly NavProject[] }> => rpc('nav.project.list', { kind });
export const createNavProject = (name: string, kind: NavProjectKind = 'map'): Promise<{ readonly project: NavProject }> => rpc('nav.project.create', { name, kind });
