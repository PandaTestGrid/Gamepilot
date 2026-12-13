/**
 * 视频录制分段（时间轴上的一个 take）。
 *
 * 这个类型横跨 features / layout / lib（训练数据集保存、录制面板、YOLO 标注都用到），
 * 所以落在 `lib/`，避免 `lib/` 反向 import `features/`。
 */
export interface RecordingTake {
  readonly id: string;
  readonly recordingId: string;
  readonly label: string;
  readonly indices: number[];
  readonly createdAt: number;
  readonly fps?: number;
}
