/** Built-in actions shared by the plus and slash entry points. */
import {
  Camera,
  FlaskConical,
  MessageSquarePlus,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import { useMemo } from 'react';

export type SlashCommandKind = 'plugin-mode' | 'screenshot' | 'dry-run' | 'new-chat';

export interface SlashCommandItem {
  readonly id: string;
  readonly kind: SlashCommandKind;
  readonly trigger: string;
  readonly triggers: readonly string[];
  readonly title: string;
  readonly description: string;
  readonly checked?: boolean;
  readonly Icon: LucideIcon;
}

export function useSlashCommands(pluginMode: boolean, dryRun: boolean): readonly SlashCommandItem[] {
  return useMemo<readonly SlashCommandItem[]>(() => [
    ...(!pluginMode ? [{
      id: 'plugin-mode',
      kind: 'plugin-mode' as const,
      trigger: '插件',
      triggers: ['plugin', '插件模式'],
      title: '插件',
      description: '让 AI 编写带面板的扩展',
      Icon: Wrench,
    }] : []),
    {
      id: 'screenshot',
      kind: 'screenshot',
      trigger: '截图',
      triggers: ['screenshot', 'shot'],
      title: '截图',
      description: '附加当前设备画面',
      Icon: Camera,
    },
    {
      id: 'dry-run',
      kind: 'dry-run',
      trigger: '演练',
      triggers: ['dry', 'dry-run'],
      title: '演练模式',
      description: dryRun ? '关闭演练模式' : '开启演练模式',
      checked: dryRun,
      Icon: FlaskConical,
    },
    {
      id: 'new-chat',
      kind: 'new-chat',
      trigger: '新对话',
      triggers: ['new', 'clear'],
      title: '新对话',
      description: '清空当前会话',
      Icon: MessageSquarePlus,
    },
  ], [dryRun, pluginMode]);
}
