import type { AnnotationSnapshot } from '@/lib/rpc/training';

type Mark = { readonly imageSourceId?: string; readonly recordingId?: string; readonly frameIndex?: number; readonly sample?: boolean; readonly enabled: boolean; readonly image: string; readonly label: string; readonly rect: readonly [number, number, number, number]; readonly width: number; readonly height: number };

/** 一张图（或一帧录像）的来源：存进数据集后重新打开才知道它是哪段录像的第几帧。 */
export interface ImageSource {
  readonly recordingId: string;
  readonly frameIndex: number;
}

export interface AnnotationPayload {
  readonly annotationSnapshot: AnnotationSnapshot;
  /** 与 `annotationSnapshot.images` 一一对应；不是录像帧就是 null。 */
  readonly imageSources: readonly (ImageSource | null)[];
  /** YOLOE 模板样本（带参考图与所属帧）：跟数据集一起保存，换帧/重开还在。 */
  readonly samples: readonly SamplePayload[];
}

/** 一个模板样本：类别、框、所属帧与参考图（data URL）。 */
export interface SamplePayload {
  readonly label: string;
  readonly rect: readonly [number, number, number, number];
  readonly width: number;
  readonly height: number;
  readonly image: string;
  readonly source?: ImageSource;
  /** false = 暂时不参与检测；照样保存，不能因为关掉就从数据集里消失。 */
  readonly enabled?: boolean;
}

/** 把画面上的样本导成模板清单（不含训练标注）。 */
export function samplePayload(marks: readonly Mark[]): SamplePayload[] {
  const samples: SamplePayload[] = [];
  for (const mark of marks) {
    if (mark.sample === false || !mark.image || !mark.label.trim()) continue;
    samples.push({
      label: mark.label.trim(),
      rect: [...mark.rect] as [number, number, number, number],
      width: mark.width,
      height: mark.height,
      image: mark.image,
      enabled: mark.enabled,
      ...(mark.recordingId !== undefined && mark.frameIndex !== undefined
        ? { source: { recordingId: mark.recordingId, frameIndex: mark.frameIndex } }
        : {}),
    });
  }
  return samples;
}

/** Capture values, not the live editor array; preserve sample/annotation separation. */
export function annotationPayload(marks: readonly Mark[]): AnnotationPayload {
  const images: string[] = [];
  const sources: (ImageSource | null)[] = [];
  const indexes = new Map<string, number>();
  const annotations: AnnotationSnapshot['annotations'][number][] = [];
  for (const mark of marks) {
    if (mark.sample !== false || !mark.enabled || !mark.image || !mark.label.trim()) continue;
    const key = mark.recordingId !== undefined && mark.frameIndex !== undefined
      ? JSON.stringify(['recording', mark.recordingId, mark.frameIndex])
      : JSON.stringify(['image', mark.imageSourceId ?? mark.image]);
    let imageId = indexes.get(key);
    if (imageId === undefined) {
      imageId = images.length;
      indexes.set(key, imageId);
      images.push(mark.image);
      sources.push(
        mark.recordingId !== undefined && mark.frameIndex !== undefined
          ? { recordingId: mark.recordingId, frameIndex: mark.frameIndex }
          : null,
      );
    }
    annotations.push({ imageId, label: mark.label.trim(), rect: [...mark.rect], width: mark.width, height: mark.height });
  }
  return { annotationSnapshot: { images, annotations }, imageSources: sources, samples: samplePayload(marks) };
}

/** 训练入口的载荷：快照 + 与 `images` 等长的并行来源（分组切分用，不放进快照本身）。 */
export interface TrainingPayload {
  readonly annotationSnapshot: AnnotationSnapshot;
  readonly imageSources: readonly (ImageSource | null)[];
}

/**
 * 训练请求用的 `{ annotationSnapshot, imageSources }`。
 * `imageSources[i]` 对应 `annotationSnapshot.images[i]`；非录像图或来源不合法（空 id、负/非整数帧号）
 * 一律为 null，避免引擎整体拒绝请求。`recordingId` 只用于相等比较。
 */
export function trainingPayload(marks: readonly Mark[]): TrainingPayload {
  const { annotationSnapshot: snapshot, imageSources } = annotationPayload(marks);
  return {
    annotationSnapshot: snapshot,
    imageSources: imageSources.map((source) =>
      source && source.recordingId.trim() !== '' && Number.isInteger(source.frameIndex) && source.frameIndex >= 0
        ? { recordingId: source.recordingId, frameIndex: source.frameIndex }
        : null,
    ),
  };
}

/** 只要训练快照的调用方（训练预览等）：来源信息不进训练契约。 */
export function annotationSnapshot(marks: readonly Mark[]): AnnotationSnapshot {
  return annotationPayload(marks).annotationSnapshot;
}
