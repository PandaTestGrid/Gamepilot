import type { Snapshot } from './types';

export interface AnnotationFrameSource {
  readonly image: string;
  readonly imageSourceId?: string;
  readonly recordingId?: string;
  readonly frameIndex?: number;
}

/** 录像帧以来源定位，不依赖重新编码或缓存后的图片 URL。 */
export function matchesAnnotationFrame(source: AnnotationFrameSource, frame: Snapshot | null): boolean {
  if (!frame) return false;
  if (source.recordingId !== undefined || frame.recordingId !== undefined) {
    return (
      source.recordingId !== undefined &&
      source.frameIndex !== undefined &&
      source.recordingId === frame.recordingId &&
      source.frameIndex === frame.frameIndex
    );
  }
  if (source.imageSourceId !== undefined || frame.imageSourceId !== undefined) {
    return source.imageSourceId !== undefined && source.imageSourceId === frame.imageSourceId;
  }
  return source.image === frame.url;
}

export function annotationFrameKey(deviceId: string, frame: Snapshot | null): string {
  return frame?.recordingId !== undefined && frame.frameIndex !== undefined
    ? JSON.stringify([deviceId, frame.recordingId, frame.frameIndex])
    : JSON.stringify([deviceId, frame?.imageSourceId ?? frame?.url, frame?.width, frame?.height]);
}
