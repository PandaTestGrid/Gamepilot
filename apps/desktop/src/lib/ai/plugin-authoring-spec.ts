import type { ExtensionCreateParams } from '@/lib/rpc/extensions';

export type PluginDraftSpec = ExtensionCreateParams & {
  readonly view: NonNullable<ExtensionCreateParams['view']>;
  readonly commands: NonNullable<ExtensionCreateParams['commands']>;
};

function object(value: unknown, keys: readonly string[], label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some((key) => !keys.includes(key))) {
    throw new Error(`${label}格式无效`);
  }
  return value as Record<string, unknown>;
}

function field(value: unknown, label: string, max: number, optional = false): string {
  if (optional && value === undefined) return '';
  if (typeof value !== 'string' || (!optional && !value.trim()) || value.length > max) {
    throw new Error(`${label}无效（最多 ${max} 字符）`);
  }
  return value;
}

const ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const MAX_CODE = 50_000;
const ident = (value: unknown): string => {
  if (typeof value !== 'string' || !ID.test(value)) throw new Error('插件或命令 ID 无效');
  return value;
};

export function parsePluginDraft(value: unknown): PluginDraftSpec {
  const raw = object(value, ['id', 'name', 'description', 'version', 'view', 'commands'], '插件');
  const view = object(raw.view, ['title', 'render', 'action'], '插件面板');
  const title = field(view.title, '面板标题', 128).trim();
  const render = field(view.render, '渲染代码', MAX_CODE);
  const action = field(view.action, '交互代码', MAX_CODE, true);
  const version = field(raw.version, '版本', 64, true);
  const description = field(raw.description, '插件说明', 500, true).trim();
  if (version && !/^\d+\.\d+\.\d+$/.test(version)) throw new Error('版本须为 x.y.z');
  const entries = raw.commands === undefined ? [] : raw.commands;
  if (!Array.isArray(entries) || entries.length > 16) throw new Error('插件命令最多 16 项');
  const commands = entries.map((value: unknown) => {
    const command = object(value, ['id', 'title', 'code'], '插件命令');
    return {
      id: ident(command.id),
      title: field(command.title, '命令标题', 128).trim(),
      code: field(command.code, '命令代码', MAX_CODE),
    };
  });
  if (new Set(commands.map(({ id }) => id)).size !== commands.length) throw new Error('命令 ID 重复');
  if (commands.reduce((size, { code }) => size + code.length, render.length + action.length) > MAX_CODE) {
    throw new Error('插件代码总长度不能超过 50000 字符');
  }
  return {
    id: ident(raw.id),
    name: field(raw.name, '插件名称', 128).trim(),
    ...(description ? { description } : {}),
    ...(version ? { version } : {}),
    view: { title, render, ...(action.trim() ? { action } : {}) },
    commands,
  };
}
