import { createExtension, listExtensions, loadExtensionView, runExtensionCommand } from '@/lib/rpc/extensions';
import { publishExtensionChange } from '@/lib/window/extension-events';
import type { ToolOutcome } from './agent-tool-defs';
import { asText } from './agent-tool-utils';
import { parsePluginDraft } from './plugin-authoring-spec';

type PluginToolName = 'list_plugins' | 'create_plugin' | 'run_plugin';

/** Executes the plugin RPCs after the central agent executor has checked permissions. */
export async function executePluginTool(name: PluginToolName, args: Record<string, unknown>): Promise<ToolOutcome> {
  switch (name) {
    case 'list_plugins': {
      const data = await listExtensions();
      const plugins = data.extensions
        .filter((item) => item.enabled)
        .map((item) => ({
          id: item.id,
          name: item.name,
          version: item.version,
          commands: item.commands,
          views: item.views,
        }));
      return {
        content: JSON.stringify({ plugins }),
        label: '查看插件',
        detail: `${plugins.length} 个已启用插件`,
      };
    }
    case 'create_plugin': {
      const result = await createExtension(parsePluginDraft(args));
      if (!result.installed || !result.enabled) throw new Error('插件未安装并启用');
      publishExtensionChange();
      return {
        content: JSON.stringify(result),
        label: '创建插件',
        detail: `${result.name} · 扩展 → 已安装`,
        plugin: {
          kind: 'installed', extensionId: result.id, name: result.name, version: result.version,
          view: result.views?.[0],
        },
      };
    }
    case 'run_plugin': {
      const extension = asText(args.extension).trim();
      const command = asText(args.command).trim();
      const view = asText(args.view).trim();
      if (!extension || Boolean(command) === Boolean(view)) {
        throw new Error('run_plugin 需要 extension，并指定 command 或 view（二选一）');
      }
      if (view) {
        const result = await loadExtensionView(extension, view);
        return {
          content: JSON.stringify({ extension, view, title: result.view.title, loaded: true }),
          label: '验证插件面板',
          detail: `${result.extension.name} · ${result.view.title}`,
          plugin: {
            kind: 'tested', extensionId: result.extension.id, name: result.extension.name,
            version: result.extension.version, view: result.view,
          },
        };
      }
      const commandArgs = args.args && typeof args.args === 'object' && !Array.isArray(args.args)
        ? args.args as Record<string, unknown>
        : undefined;
      const result = await runExtensionCommand(extension, command, commandArgs);
      return {
        content: JSON.stringify({ extension, command, result: result.result }),
        label: '运行插件',
        detail: `${extension}/${command}`,
      };
    }
  }
}
