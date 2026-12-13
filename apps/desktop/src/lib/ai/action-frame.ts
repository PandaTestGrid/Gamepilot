/**
 * 画面帧 → 缩放 + base64：送给操作模型前按「画质（最长边）」压缩，越小推理越快。
 *
 * 只缩不放（原图比 maxSide 小就原样），输出 JPEG q0.9。
 */

export interface EncodedFrame {
  readonly base64: string;
  readonly dataUrl: string;
  readonly width: number;
  readonly height: number;
}

function rawBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

export async function encodeFrame(frame: ArrayBuffer, maxSide: number): Promise<EncodedFrame> {
  const blob = new Blob([frame], { type: 'image/jpeg' });
  if (typeof createImageBitmap !== 'function') {
    const base64 = rawBase64(frame);
    return { base64, dataUrl: `data:image/jpeg;base64,${base64}`, width: 0, height: 0 };
  }
  const bitmap = await createImageBitmap(blob);
  try {
    const naturalWidth = bitmap.width;
    const naturalHeight = bitmap.height;
    const longest = Math.max(naturalWidth, naturalHeight);
    const scale = maxSide > 0 && longest > maxSide ? maxSide / longest : 1;
    const width = Math.max(1, Math.round(naturalWidth * scale));
    const height = Math.max(1, Math.round(naturalHeight * scale));
    if (scale >= 1) {
      const base64 = rawBase64(frame);
      return { base64, dataUrl: `data:image/jpeg;base64,${base64}`, width: naturalWidth, height: naturalHeight };
    }
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      const base64 = rawBase64(frame);
      return { base64, dataUrl: `data:image/jpeg;base64,${base64}`, width: naturalWidth, height: naturalHeight };
    }
    ctx.drawImage(bitmap, 0, 0, width, height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.9);
    return { base64: dataUrl.replace(/^data:image\/jpeg;base64,/, ''), dataUrl, width, height };
  } finally {
    bitmap.close();
  }
}
