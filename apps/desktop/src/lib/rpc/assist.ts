import { rpc } from './transport';
import type { YoloPreviewDet } from './recognizers';

/**
 * 数据标注专用的 YOLOE 单帧标注（`assist.annotate`）。
 *
 * 与 `previewYolo`（AI 识别的实时检测）分开：走独立的辅助标注 worker，
 * 不占用、也不改变运行时识别的模型与示例。
 */
export interface AssistAnnotatePayload {
  readonly assistModel: string;
  readonly targetImage: string;
  readonly targetId: string;
  readonly examples: ReadonlyArray<{
    readonly rect: readonly [number, number, number, number];
    readonly label: string;
    /** 示例自己的图（data URL）；缺省时引擎退回目标帧 */
    readonly image?: string;
  }>;
  readonly conf?: number;
  readonly iou?: number;
  readonly imgsz?: number;
  readonly tile?: boolean;
  readonly tileSize?: number;
  readonly tileOverlap?: number;
  readonly textPrompts?: ReadonlyArray<{ readonly label: string; readonly text: string }>;
  readonly roi?: readonly [number, number, number, number] | null;
}

export interface AssistAnnotateResult {
  /** 原样回传的 targetId，前端据此确认结果对应哪一帧 */
  readonly targetId: string;
  readonly dets: YoloPreviewDet[];
  readonly width: number;
  readonly height: number;
  readonly ms: number;
  readonly inferMs: number;
  readonly queueMs: number;
  readonly device: string;
}

export function assistAnnotate(payload: AssistAnnotatePayload): Promise<AssistAnnotateResult> {
  return rpc<AssistAnnotateResult>('assist.annotate', { ...payload });
}
