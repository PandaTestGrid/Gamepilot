/**
 * 运行平台判断。
 *
 * 只服务窗口 chrome 这类需要分平台的地方：macOS 主窗口保留原生标题栏（系统红绿灯），
 * Windows 走自绘标题栏（前端画 `— □ ✕`）。用 UA 判断而不是引 `@tauri-apps/plugin-os`：
 * 前端只需要知道「要不要自己画窗口按钮」，没必要为这一处加插件依赖。
 */
export function isMacOS(
  userAgent: string = typeof navigator === 'undefined' ? '' : navigator.userAgent,
): boolean {
  return /Macintosh|Mac OS X/.test(userAgent);
}
