/** Clipboard image helpers for the AI composer (Ctrl+V screenshots). */

export const MAX_CLIPBOARD_IMAGE_BYTES = 16 * 1024 * 1024;

export function clipboardImageFile(data: DataTransfer | null): File | null {
  if (!data) return null;
  for (let index = 0; index < data.items.length; index += 1) {
    const item = data.items[index];
    if (item?.kind === 'file' && item.type.startsWith('image/')) {
      const file = item.getAsFile();
      if (file) return file;
    }
  }
  for (let index = 0; index < data.files.length; index += 1) {
    const file = data.files[index];
    if (file?.type.startsWith('image/')) return file;
  }
  return null;
}

export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string' && reader.result) {
        resolve(reader.result);
        return;
      }
      reject(new Error('文件内容为空'));
    };
    reader.onerror = () => reject(reader.error ?? new Error('读取失败'));
    reader.readAsDataURL(file);
  });
}
