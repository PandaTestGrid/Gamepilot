/** Fetch the current device frame with the user's visible markup baked in for vision models. */
import { compositeMarkupJpeg } from '@/lib/device/screen-markup';
import { fetchFrameDataUrl, liveVideoFrame } from '@/lib/rpc';
import { useScreenMarkupStore } from '@/stores/screenMarkup.store';

export async function annotatedFrameDataUrl(deviceId: string, options?: { readonly fresh: boolean; readonly afterTs?: number }): Promise<string | null> {
  const image = options?.fresh
    ? (await liveVideoFrame(deviceId, -1, options.afterTs)).image
    : await fetchFrameDataUrl(deviceId);
  if (!image) return null;
  const strokes = useScreenMarkupStore.getState().strokes[deviceId] ?? [];
  if (!strokes.length) return image;
  try {
    return await compositeMarkupJpeg(image, strokes);
  } catch {
    return image;
  }
}
