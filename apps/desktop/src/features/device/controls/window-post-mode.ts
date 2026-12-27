/**
 * 本机窗口的输入投递方式（手动与 AI 共用）：纯函数，不碰 React。
 *   - Windows `global`：前台 SendInput（会激活目标窗口，操作后焦点留在游戏）；
 *   - Windows `sync`：后台同步 SendMessage（Win32 消息直送窗口过程；不抢焦点）；
 *   - Windows `desktop`：优先 UIA，没命中再发同步消息（post=hybrid&strategy=uia）；
 *   - macOS `pid`：后台 CGEventPostToPid（不移动鼠标/不抢焦点，但部分 App 会忽略）；
 *   - macOS `global`：前台 CGEventPost（会激活窗口并移动鼠标，结束后还原；最可靠）。
 *
 * 引擎仍支持 `post=message` / `post=hybrid` / `cursor=1`，需要时手输 URI 即可。
 */
export type WindowPostMode = 'global' | 'sync' | 'desktop';
export type MacWindowPostMode = 'pid' | 'global';

/** 从连接 URI 里读出当前投递方式（老 URI 没写 post 时按后台 sync 处理）。 */
export function windowPostModeFromUri(uri: string): WindowPostMode {
  const params = new URLSearchParams(uri.split('?')[1]);
  const post = params.get('post')?.toLowerCase();
  if (params.get('strategy')?.toLowerCase() === 'uia') return 'desktop';
  if (post === 'global' || post === 'hybrid') return 'global';
  return 'sync';
}

/** 把输入方式拼进连接 URI（先清掉旧的 post/cursor/strategy 参数，重复调用不会叠加）。 */
export function withPostMode(uri: string, mode: WindowPostMode): string {
  const cleaned = uri
    .replace(/([?&])(post|cursor|strategy)=[^&]*/g, '')
    .replace(/\?&/, '?')
    .replace(/&$/, '');
  const separator = cleaned.includes('?') ? '&' : '?';
  return mode === 'desktop'
    ? `${cleaned}${separator}post=hybrid&strategy=uia`
    : `${cleaned}${separator}post=${mode}`;
}

/** 这个 URI 是不是 Windows 本机窗口。 */
export function isWindowsWindowUri(uri: string): boolean {
  return /^windows:\/\//i.test(uri);
}

/** 这个 URI 是不是 macOS 本机窗口。 */
export function isMacWindowUri(uri: string): boolean {
  return /^mac:\/\//i.test(uri);
}

/** 读出 macOS 窗口的输入方式（老 URI 没写 post 时按后台 pid 处理）。 */
export function macWindowPostModeFromUri(uri: string): MacWindowPostMode {
  const params = new URLSearchParams(uri.split('?')[1]);
  return params.get('post')?.toLowerCase() === 'global' ? 'global' : 'pid';
}

/** 把 macOS 输入方式写进 URI；后台 pid 用引擎默认值，不额外拼参数。 */
export function withMacWindowPostMode(uri: string, mode: MacWindowPostMode): string {
  const cleaned = uri
    .replace(/([?&])post=[^&]*/g, '')
    .replace(/\?&/, '?')
    .replace(/&$/, '');
  if (mode === 'pid') {
    return cleaned;
  }
  const separator = cleaned.includes('?') ? '&' : '?';
  return `${cleaned}${separator}post=global`;
}