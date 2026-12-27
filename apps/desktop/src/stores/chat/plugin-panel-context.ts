import type { PluginPanelContext } from '@/lib/ai/plugin-panel-tools';
import type { ChatMessage } from './chat-message';

export function pluginPanelContext(
  messages: readonly ChatMessage[],
  signal: AbortSignal,
  scopeIsCurrent: () => boolean,
  releaseInput: () => Promise<void>,
): PluginPanelContext {
  const recent = messages.findLast(({ tool }) =>
    tool?.status === 'done' && tool.plugin && 'extensionId' in tool.plugin)?.tool?.plugin;
  const checkScope = (): void => {
    if (signal.aborted) throw new Error('插件操作已取消');
    if (!scopeIsCurrent()) throw new Error('当前平台、工作区或权限已变化，插件操作已停止');
  };
  return {
    signal,
    recent: recent && 'extensionId' in recent ? recent : undefined,
    checkScope,
    releaseInput,
  };
}
