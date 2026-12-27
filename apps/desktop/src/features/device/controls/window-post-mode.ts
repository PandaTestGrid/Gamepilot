/**
 * Windows 本机窗口的输入投递方式（手动与 AI 共用）：纯函数，不碰 React。
 *   - `global`：前台 SendInput（会激活目标窗口，操作后焦点留在游戏）；
 *   - `sync`：后台同步 SendMessage（Win32 消息直送窗口过程；不抢焦点）；
 *   - `desktop`：优先 UIA，没命中再发同步消息（post=hybrid&strategy=uia）。
 *
 * 引擎仍支持 `post=message` / `post=hybrid` / `cursor=1`，需要时手输 URI 即可。
 */
export type WindowPostMode = 'global' | 'sync' | 'desktop';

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

/** 这个 URI 是不是 Windows 本机窗口（只有它支持 post= 前台/后台切换；macOS 是 Mac://）。 */
export function isWindowsWindowUri(uri: string): boolean {
  return /^windows:\/\//i.test(uri);
}