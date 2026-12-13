import type { ExampleMark } from './types';
import type { RecordingTake } from '../YoloMediaPanels';

export type YoloEditorMode = 'recognizer' | 'dataset';
export interface DatasetEditorOptions {
  editorMode?: YoloEditorMode;
  datasetId?: string;
  /** Dataset media owner; never used for live device capture or control. */
  mediaSessionId?: string;
  datasetName?: string;
  initialDatasetMarks?: ExampleMark[];
  initialDatasetRecordings?: RecordingTake[];
  onSaveDataset?: (marks: readonly ExampleMark[], recordings?: readonly RecordingTake[]) => Promise<void>;
  onDatasetMarksChange?: (marks: readonly ExampleMark[], recordings?: readonly RecordingTake[]) => void;
}

/** Clone at domain boundaries: datasets never carry recognizer references. */
export function datasetMarks(marks: readonly ExampleMark[]): ExampleMark[] {
  return marks.map((mark) => ({ ...mark, rect: [...mark.rect], sample: false }));
}

/** 恢复编辑器时用的克隆：保留样本/标注标记（模板样本不能变成训练标注）。 */
export function cloneDatasetMarks(marks: readonly ExampleMark[]): ExampleMark[] {
  return marks.map((mark) => ({ ...mark, rect: [...mark.rect] }));
}
