/** 示范数据采集 RPC：引擎把画面和动作写到 `<config>/datasets/<id>`。 */
import { rpc } from './transport';

export interface DatasetStart {
  readonly datasetId: string;
  readonly dir: string;
}

export interface DatasetFrame {
  readonly image: string;
  readonly action: string;
  readonly t: number;
}

export function startDataset(task: string, keyBindings: string, intervalMs: number): Promise<DatasetStart> {
  return rpc<DatasetStart>('dataset.save', { action: 'start', task, keyBindings, intervalMs });
}

export function appendDatasetFrames(
  datasetId: string,
  index: number,
  frames: readonly DatasetFrame[],
): Promise<{ count: number }> {
  return rpc<{ count: number }>('dataset.save', {
    action: 'append',
    datasetId,
    index,
    frames: frames as unknown as Record<string, unknown>[],
  });
}

export function resetDataset(datasetId: string): Promise<{ count: number }> {
  return rpc<{ count: number }>('dataset.save', { action: 'reset', datasetId });
}

export function stopDataset(datasetId: string, count: number): Promise<{ dir: string; count: number }> {
  return rpc<{ dir: string; count: number }>('dataset.save', { action: 'stop', datasetId, count });
}

export interface DatasetSummary {
  readonly datasetId: string;
  readonly task: string;
  readonly count: number;
  readonly startedAt: number;
  readonly dir: string;
}

export interface DemoSample {
  readonly index: number;
  readonly t: number;
  readonly action: string;
  readonly frame: string;
}

export function listDatasets(): Promise<{ datasets: DatasetSummary[] }> {
  return rpc<{ datasets: DatasetSummary[] }>('dataset.list', {});
}

export function readDataset(
  datasetId: string,
): Promise<{ meta: Record<string, unknown>; samples: DemoSample[] }> {
  return rpc<{ meta: Record<string, unknown>; samples: DemoSample[] }>('dataset.read', { datasetId });
}

export function datasetFrame(datasetId: string, index: number): Promise<{ index: number; image: string }> {
  return rpc<{ index: number; image: string }>('dataset.frame', { datasetId, index });
}
