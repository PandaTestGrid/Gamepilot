/** Reference prompts and training annotations have separate persistence boundaries. */
import type { YoloTextPrompt } from '@/lib/rpc/recognizers';
import { rpc } from '@/lib/rpc/transport';
import { MARK_COLORS, isLabelMark, type ExampleMark } from './types';

export function validTextPrompts(prompts: readonly YoloTextPrompt[]): YoloTextPrompt[] {
  return prompts
    .filter((prompt) => prompt.label.trim() && prompt.text.trim())
    .map((prompt) => ({ label: prompt.label.trim(), text: prompt.text.trim() }));
}

/** 录像来源（录像 id + 帧号）要么都有要么都没有；截图标注两者都不带。 */
function frameSource(mark: Pick<ExampleMark, 'recordingId' | 'frameIndex'>) {
  return mark.recordingId && mark.frameIndex !== undefined
    ? { recordingId: mark.recordingId, frameIndex: mark.frameIndex }
    : {};
}

export function saveTrainingAnnotations(deviceId: string, label: string, marks: readonly ExampleMark[]) {
  const images: string[] = [];
  const positions = new Map<string, number>();
  const annotations = marks.filter(isLabelMark).filter((mark) => mark.enabled).map((mark) => {
    let imageId = positions.get(mark.image);
    if (imageId === undefined) {
      imageId = images.length;
      images.push(mark.image);
      positions.set(mark.image, imageId);
    }
    return { rect: mark.rect, label: mark.label, imageId, width: mark.width, height: mark.height, ...frameSource(mark) };
  });
  return rpc('recognizer.annotations.save', { deviceId, label, includeImages: false, images, annotations });
}

export async function loadTrainingAnnotations(deviceId: string, label: string): Promise<ExampleMark[]> {
  const result = await rpc<{
    annotations: Array<{
      rect: ExampleMark['rect'];
      label: string;
      image: string;
      width: number;
      height: number;
      recordingId?: string;
      frameIndex?: number;
    }>;
  }>('recognizer.annotations.load', { deviceId, label });
  return result.annotations.map(({ rect, label: name, image, width, height, ...source }, index) => ({
    rect,
    label: name,
    image,
    width,
    height,
    ...frameSource(source),
    id: `annotation-${index}`,
    sample: false,
    enabled: true,
    color: MARK_COLORS[index % MARK_COLORS.length] ?? '#4ade80',
  }));
}
