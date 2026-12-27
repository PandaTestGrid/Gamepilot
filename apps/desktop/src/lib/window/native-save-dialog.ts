import type { FilePick } from './native-dialog';

type DialogModule = {
  save: (options?: {
    title?: string;
    defaultPath?: string;
    filters?: { name: string; extensions: string[] }[];
  }) => Promise<string | null>;
};

async function savePath(
  title: string,
  name: string,
  extension: string,
  filterName = extension.toUpperCase(),
): Promise<FilePick> {
  try {
    const dialog: DialogModule = await import('@tauri-apps/plugin-dialog');
    const path = await dialog.save({
      title,
      defaultPath: `${name}.${extension}`,
      filters: [{ name: filterName, extensions: [extension] }],
    });
    return typeof path === 'string' && path.trim()
      ? { kind: 'picked', path: path.trim() }
      : { kind: 'cancelled' };
  } catch (cause) {
    return { kind: 'unavailable', reason: cause instanceof Error ? cause.message : String(cause) };
  }
}

export async function saveImagePath(name: string, extension: string): Promise<FilePick> {
  return savePath('导出图片', name, extension);
}

export async function saveScreenRecordingPath(name: string): Promise<FilePick> {
  return savePath('保存录屏', name, 'mp4', 'MP4');
}
