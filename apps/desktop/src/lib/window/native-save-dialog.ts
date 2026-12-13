import type { FilePick } from './native-dialog';
export async function saveImagePath(name: string, extension: string): Promise<FilePick> {
  try {
    const { save } = await import('@tauri-apps/plugin-dialog');
    const path = await save({ title: '导出图片', defaultPath: `${name}.${extension}`, filters: [{ name: extension.toUpperCase(), extensions: [extension] }] });
    return path ? { kind: 'picked', path } : { kind: 'cancelled' };
  } catch (cause) { return { kind: 'unavailable', reason: cause instanceof Error ? cause.message : String(cause) }; }
}
