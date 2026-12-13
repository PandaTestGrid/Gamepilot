/**
 * 工作流导出的原生能力：系统保存对话框选 .zip 路径 + 在文件管理器定位。
 *
 * 导出内容由引擎 `workflow.export` 打成 zip，前端只负责让用户挑一个落点再调 RPC ——
 * 所以这里不再写文件、不再 invoke 任何写盘命令，只做「选路径」和「定位路径」。
 *
 * 契约同 native-dialog.ts：**动态 import + try/catch**。插件没装、权限没给、在浏览器 / vitest
 * 里跑，这些都会抛 —— 一律降级成带原因的 `unavailable`，不把异常抛给界面。
 * 三种结果必须分开，否则用户点了「取消」会看到一句红字：
 *   - `picked`：用户选好了路径（引擎写盘、toast 展示都用它）
 *   - `cancelled`：对话框正常弹出、用户点了取消（什么都不该发生）
 *   - `unavailable`：插件 / 权限 / 环境问题，导出入口应提示不可用
 */
export type PickSavePathOutcome =
  | { readonly kind: 'picked'; readonly path: string }
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'unavailable'; readonly reason: string };

export type PickSavePathOptions = {
  readonly suggestedName: string;
  readonly title?: string;
  readonly extensions?: readonly string[];
};

/**
 * 只声明用到的两个方法，跟 native-dialog.ts 一致。
 * 用 `typeof import(...)` 会被 @typescript-eslint/consistent-type-imports 拦下，
 * 而动态 import 又没法写成顶层 type import。
 */
type DialogModule = {
  save: (options?: {
    title?: string;
    defaultPath?: string;
    filters?: { name: string; extensions: string[] }[];
  }) => Promise<string | null>;
};

type CoreModule = {
  invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
};

/** 弹系统保存对话框，只拿路径（.zip 由引擎写入）；拿不到就说明原因。 */
export async function pickSavePath(options: PickSavePathOptions): Promise<PickSavePathOutcome> {
  let dialog: DialogModule;
  try {
    dialog = await import('@tauri-apps/plugin-dialog');
  } catch (error) {
    return { kind: 'unavailable', reason: `插件加载失败：${describe(error)}` };
  }

  let picked: string | null;
  try {
    picked = await dialog.save({
      title: options.title,
      defaultPath: options.suggestedName,
      filters: [{ name: 'ZIP', extensions: [...(options.extensions ?? ['zip'])] }],
    });
  } catch (error) {
    return { kind: 'unavailable', reason: describe(error) };
  }
  if (typeof picked !== 'string' || !picked.trim()) {
    return { kind: 'cancelled' };
  }
  return { kind: 'picked', path: picked.trim() };
}

/** 在系统文件管理器里定位刚导出的文件；成功返回 true，任何失败都只返回 false（不抛）。 */
export async function revealPath(path: string): Promise<boolean> {
  const target = path.trim();
  if (!target) {
    return false;
  }
  try {
    const core: CoreModule = await import('@tauri-apps/api/core');
    await core.invoke('reveal_path', { path: target });
    return true;
  } catch {
    return false;
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
