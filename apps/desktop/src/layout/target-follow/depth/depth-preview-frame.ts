/** Binary frame snapshot: do not hold native stream mutex during base64 encoding. */
import { fetchFrame } from '@/lib/rpc/devices';

export async function depthPreviewFrame(deviceId: string, imageUrl?: string): Promise<string | null> {
  if (imageUrl?.startsWith('data:image/')) return imageUrl;
  // Start copying before any inference queue wait: stream blob URLs are recycled.
  // A revoked blob is a dropped recognition frame, not a second native pull.
  let blob: Blob;
  if (imageUrl?.startsWith('blob:')) {
    const response = await fetch(imageUrl);
    if (!response.ok) throw new Error('投屏快照已失效');
    blob = await response.blob();
  } else {
    const bytes = await fetchFrame(deviceId);
    if (!bytes) return null;
    blob = new Blob([bytes], { type: 'image/jpeg' });
  }
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('深度预览快照读取失败'));
    reader.onerror = () => reject(reader.error ?? new Error('深度预览快照读取失败'));
    reader.readAsDataURL(blob);
  });
}
