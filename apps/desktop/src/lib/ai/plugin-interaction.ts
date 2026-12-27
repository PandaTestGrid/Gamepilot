import type { ExtensionView } from '@/lib/rpc/extensions';
import { parsePluginDraft, type PluginDraftSpec } from './plugin-authoring-spec';

export const PLUGIN_QUESTION_TOOL = 'ask_plugin_user';
export const isPluginPanelTool = (name: string): name is 'open_plugin' | 'test_plugin' =>
  name === 'open_plugin' || name === 'test_plugin';
export const PLUGIN_REPLY_LIMIT = 2000;
// A plan already has a host-owned approval button. Model options are for changes only.
const APPROVAL_OPTION = /^(?:按此(?:方案)?(?:实现|做|执行)|按(?:这个|当前|上述|上面(?:的)?|该)(?:方案)?(?:做|执行|实现|开始)|确认(?:这个|当前|该)?方案|就按(?:这个|该)?方案(?:做|实现)?|确认(?:并)?开始(?:实现)?|同意(?:方案)?|接受(?:方案)?|同意并(?:做|实现|执行)|继续(?:实现|执行)|开始实现)$/u;
export const isPluginTool = (name: string): boolean =>
  isPluginPanelTool(name) || [PLUGIN_QUESTION_TOOL, 'list_plugins', 'create_plugin', 'run_plugin'].includes(name);

export interface PluginQuestion {
  readonly kind: 'question';
  readonly mode: 'clarify' | 'plan';
  readonly prompt: string;
  readonly options: readonly string[];
  readonly reply?: string;
}

export interface PluginDraftCard {
  readonly kind: 'draft';
  readonly name: string;
  readonly spec?: PluginDraftSpec;
}

interface PluginResultTarget {
  readonly extensionId: string;
  readonly name: string;
  readonly version: string;
  readonly view?: ExtensionView;
}

export type PluginResultCard = PluginResultTarget & (
  | { readonly kind: 'installed' | 'tested' | 'opened' }
  | { readonly kind: 'action-tested'; readonly action: { readonly button: string; readonly detail: string } }
);

export type PluginCard = PluginQuestion | PluginDraftCard | PluginResultCard;
export type PluginReply =
  | { readonly kind: 'reply'; readonly text: string }
  | { readonly kind: 'approve' }
  | { readonly kind: 'install'; readonly spec: PluginDraftSpec }
  | { readonly kind: 'decline' };

export function parsePluginQuestion(argsJson: string, scrub: (text: string) => string): PluginQuestion {
  const raw = JSON.parse(argsJson) as { mode?: unknown; prompt?: unknown; options?: unknown } | null;
  const mode = raw?.mode;
  const prompt = typeof raw?.prompt === 'string' ? scrub(raw.prompt.trim()) : '';
  const options = raw?.options;
  if ((mode !== 'clarify' && mode !== 'plan') || !prompt || prompt.length > PLUGIN_REPLY_LIMIT) {
    throw new Error('需求卡需要问题或方案（最多 2000 字符）');
  }
  if (options !== undefined && (!Array.isArray(options) || options.length > 5 ||
      options.some((text: unknown) => typeof text !== 'string' || !text.trim() || text.length > 80))) {
    throw new Error('最多提供 5 个选项，每项不超过 80 字符');
  }
  const labels = [...new Set(((options ?? []) as string[]).map((text) => scrub(text.trim())))];
  return {
    kind: 'question',
    mode,
    prompt,
    options: mode === 'plan'
      ? labels.filter((label) => !APPROVAL_OPTION.test(label.normalize('NFKC').replace(/[\s\p{P}]/gu, '')))
      : labels,
  };
}

/** A live card is scoped to its message and the preflight lifetime of its task. */
export class PluginInteractions {
  private pending?: { id: number; card: PluginQuestion | PluginDraftCard; settle: (reply: PluginReply | null) => void };

  wait(id: number, card: PluginQuestion | PluginDraftCard, signal: AbortSignal): Promise<PluginReply | null> {
    if (signal.aborted) return Promise.resolve(null);
    this.pending?.settle(null);
    return new Promise((resolve) => {
      const abort = (): void => settle(null);
      const settle = (reply: PluginReply | null): void => {
        if (this.pending?.id !== id) return;
        this.pending = undefined;
        signal.removeEventListener('abort', abort);
        resolve(reply);
      };
      this.pending = { id, card, settle };
      signal.addEventListener('abort', abort, { once: true });
    });
  }

  answer(id: number, reply: PluginReply): boolean {
    const active = this.pending;
    if (!active || active.id !== id) return false;
    if (active.card.kind === 'question') {
      if (reply.kind === 'reply') {
        const text = reply.text.trim();
        if (!text || text.length > PLUGIN_REPLY_LIMIT) return false;
        active.settle({ kind: 'reply', text });
      } else if (reply.kind === 'approve' && active.card.mode === 'plan') active.settle(reply);
      else return false;
    } else if (reply.kind === 'decline') active.settle(reply);
    else if (reply.kind === 'install' && active.card.spec) {
      const spec = parsePluginDraft(reply.spec);
      if (spec.id !== active.card.spec.id) return false;
      active.settle({ kind: 'install', spec });
    } else return false;
    return true;
  }
}
