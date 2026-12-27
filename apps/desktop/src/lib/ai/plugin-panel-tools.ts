import { messageOf } from '@/lib/errors';
import { listExtensions, type ExtensionInfo, type ExtensionView } from '@/lib/rpc/extensions';
import { getMountedExtensionPanel, waitForMountedExtensionPanel } from '@/lib/window/extension-panel-registry';
import { extensionPanelKey, useExtensionWorkbench } from '@/stores/extension-workbench.store';
import { useWorkspaceModeStore } from '@/stores/workspace-mode.store';
import type { ToolOutcome } from './agent-tool-defs';
import { asText } from './agent-tool-utils';
import { checkPanel, panelButtons, panelLooksChanged } from './plugin-panel-inspection';
import { redactSecrets } from './redact';

export interface PluginPanelContext {
  readonly signal: AbortSignal;
  readonly recent?: { readonly extensionId: string; readonly view?: ExtensionView };
  readonly checkScope: () => void;
  readonly releaseInput: () => Promise<void>;
}

async function resolveTarget(args: Record<string, unknown>, context: PluginPanelContext) {
  const { extensions } = await listExtensions();
  context.checkScope();
  const enabled = extensions.filter((item) => item.installed && item.enabled && item.views.length);
  const workbench = useExtensionWorkbench.getState();
  const active = useWorkspaceModeStore.getState().mode === 'extension' ? workbench.panels.find(
    (item) => extensionPanelKey(item.extensionId, item.panel.id) === workbench.activeKey,
  ) : undefined;
  const requested = asText(args.extension).trim();
  let extension: ExtensionInfo | undefined;
  if (requested) {
    extension = enabled.find((item) => item.id === requested);
    if (!extension) {
      const matches = enabled.filter((item) => item.name === requested);
      if (matches.length > 1) throw new Error('有多个同名插件，请指定插件 ID');
      extension = matches[0];
    }
    if (!extension) throw new Error('找不到这个已启用插件的面板');
  } else {
    const recentId = context.recent?.extensionId;
    if (recentId) extension = enabled.find((item) => item.id === recentId);
    else if (active) extension = enabled.find((item) => item.id === active.extensionId);
    else if (enabled.length === 1) extension = enabled[0];
    if (!extension) throw new Error('请指定要打开或测试的已启用插件');
  }
  const requestedView = asText(args.view).trim();
  const preferred = requestedView || (
    !requested && context.recent?.extensionId === extension.id ? context.recent.view?.id : undefined
  ) || (active?.extensionId === extension.id ? active.panel.id : undefined);
  const view = preferred ? extension.views.find((item) => item.id === preferred)
    : extension.views.length === 1 ? extension.views[0] : undefined;
  if (!view) throw new Error(preferred ? '找不到指定的插件面板' : '插件有多个面板，请指定面板 ID');
  return { extension, view };
}

export async function executePluginPanelTool(
  name: 'open_plugin' | 'test_plugin',
  args: Record<string, unknown>,
  context: PluginPanelContext,
): Promise<ToolOutcome> {
  context.checkScope();
  for (const key of ['extension', 'view', 'button', 'expectText']) {
    if (args[key] !== undefined && typeof args[key] !== 'string') throw new Error(`${key} 必须是文本`);
  }
  if (args.expectImage !== undefined && typeof args.expectImage !== 'boolean') throw new Error('expectImage 必须是布尔值');
  const buttonLabel = asText(args.button).trim();
  if (name === 'test_plugin' && !buttonLabel) throw new Error('请指定要测试的按钮名称');
  const { extension, view } = await resolveTarget(args, context);
  context.checkScope();
  if (name === 'test_plugin' && view.kind === 'web') throw new Error('网页插件不支持自动按钮测试');
  const id = extension.id;
  const key = extensionPanelKey(id, view.id);
  const checkActive = (): void => {
    context.checkScope();
    if (useWorkspaceModeStore.getState().mode !== 'extension' || useExtensionWorkbench.getState().activeKey !== key) {
      throw new Error('插件面板已关闭或切换');
    }
  };
  useExtensionWorkbench.getState().open(id, view);
  checkActive();
  const panel = await waitForMountedExtensionPanel(id, view.id, context.signal);
  checkActive();
  const { payload } = panel;
  if (payload.extension.id !== id || payload.view.id !== view.id || payload.extension.version !== extension.version) {
    throw new Error('插件面板版本已变化，请重新打开');
  }
  const card = { extensionId: id, name: extension.name, version: extension.version, view };
  if (name === 'open_plugin') {
    const buttons = payload.kind === 'web' ? [] : panelButtons(payload.ui);
    return {
      content: JSON.stringify({
        extension: id, view: view.id, opened: true, supportsButtonTest: payload.kind !== 'web',
        availableButtons: buttons.filter((button) => !button.disabled).slice(0, 30)
          .map((button) => redactSecrets(button.label.slice(0, 120))),
      }),
      label: '打开插件',
      detail: extension.name,
      plugin: { ...card, kind: 'opened' },
    };
  }
  if (payload.kind === 'web') throw new Error('网页插件不支持自动按钮测试');
  const [button, duplicate] = panelButtons(payload.ui).filter((button) => button.label.trim() === buttonLabel);
  if (!button || duplicate) throw new Error(duplicate ? '面板上有多个同名按钮，未执行' : '面板上找不到指定按钮');
  if (button.disabled) throw new Error('按钮已禁用，未执行');
  const expectedText = asText(args.expectText).trim();
  const expectImage = args.expectImage === true;
  const before = checkPanel(payload.ui, expectedText, expectImage);
  // The executor already requires full permission. Recheck ownership after releasing input.
  await context.releaseInput();
  checkActive();
  if (getMountedExtensionPanel(id, view.id) !== panel) throw new Error('插件面板已变化，未执行');
  const result = await panel.runAction(button.action, button.values ?? {}).catch((cause: unknown) => {
    checkActive();
    const reason = redactSecrets(messageOf(cause))
      .replace(/细节见\s+.*GamePilot\.log/gi, '')
      .replace(/data:image\/[^\s,]+,[A-Za-z0-9+/=_-]*/gi, '[图片]')
      .replace(/[A-Za-z0-9+/=_-]{128,}/g, '[已省略]')
      .trim().slice(0, 500);
    throw new Error(`插件 ${id}「${buttonLabel}」执行或更新失败：${reason || '未能验证结果'}`);
  });
  checkActive();
  if (result.kind === 'web') throw new Error('操作已执行，但返回的不是声明式面板');
  await waitForMountedExtensionPanel(id, view.id, context.signal, (mounted) => mounted.payload === result);
  checkActive();
  const changed = panelLooksChanged(payload.ui, result.ui);
  const after = checkPanel(result.ui, expectedText, expectImage);
  const detail = after?.passed === false ? '不符合预期'
    : after?.passed ? before?.passed ? '符合预期（执行前已满足）' : '符合预期'
      : changed ? '面板已更新' : '面板无变化';
  return {
    content: JSON.stringify({ extension: id, view: view.id, executed: true, changed, before, after }),
    label: '测试插件按钮',
    detail,
    plugin: { ...card, kind: 'action-tested', action: { button: buttonLabel, detail } },
  };
}
