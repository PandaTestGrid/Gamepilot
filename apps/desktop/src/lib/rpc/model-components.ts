import { rpc } from './transport';

export interface ModelComponent {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly installed: boolean;
  readonly running: boolean;
  readonly sizeBytes: number;
  readonly path: string;
}
export interface ModelComponentList {
  readonly components: ModelComponent[];
  readonly root: string;
}
export const listModelComponents = (): Promise<ModelComponentList> => rpc('modelComponent.list');
