import type { NavCapture } from '@/lib/rpc/nav';

/** Normalize a captured JPEG to an immutable lossless PNG without changing its coordinate space. */
export async function freezeCapturedFrame(shot: NavCapture): Promise<NavCapture> {
  if (!Number.isInteger(shot.width) || !Number.isInteger(shot.height) || shot.width < 2 || shot.height < 2 ||
      shot.width > 2048 || shot.height > 2048 || shot.width * shot.height > 1_048_576) {
    throw new Error('标注画面尺寸超出支持范围');
  }
  const image = new Image();
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error('标注画面加载失败'));
    image.src = shot.image;
  });
  if (image.naturalWidth !== shot.width || image.naturalHeight !== shot.height) throw new Error('标注画面尺寸与截图不一致');
  const canvas = document.createElement('canvas');
  canvas.width = shot.width;
  canvas.height = shot.height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('无法冻结标注画面');
  context.drawImage(image, 0, 0);
  const png = canvas.toDataURL('image/png');
  if (!png.startsWith('data:image/png;base64,')) throw new Error('标注画面编码失败');
  return { image: png, width: shot.width, height: shot.height };
}
