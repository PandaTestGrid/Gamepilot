import type { ToolCall } from './agent-tool-defs';
import type { AgentToolPermission } from './agent-tool-permissions';
import { parsePluginDraft } from './plugin-authoring-spec';
import {
  parsePluginQuestion, PLUGIN_QUESTION_TOOL, type PluginDraftCard, type PluginQuestion, type PluginReply,
} from './plugin-interaction';

interface InteractionPort {
  readonly wait: (card: PluginQuestion | PluginDraftCard) => Promise<PluginReply | null>;
  readonly scope: () => string;
  readonly scrub: (text: string) => string;
  readonly permission: AgentToolPermission;
  readonly dryRun: boolean;
}

type PreparedPluginTool =
  | { readonly kind: 'question'; readonly card: PluginQuestion; readonly content: string }
  | { readonly kind: 'reuse'; readonly content: string }
  | { readonly kind: 'install'; readonly call: ToolCall; readonly name: string };

/** Approval is never inferred from model text, and expires when the task scope changes. */
export class PluginAuthoringTurn {
  private approvedScope: string | undefined;
  private approvedId: string | undefined;
  private declined = false;

  invalidatePlan(): void {
    this.approvedScope = undefined;
    this.approvedId = undefined;
  }

  async prepare(call: ToolCall, port: InteractionPort): Promise<PreparedPluginTool | null> {
    const { name, arguments: argsJson } = call.function;
    if (name === PLUGIN_QUESTION_TOOL) {
      const question = parsePluginQuestion(argsJson, port.scrub);
      const scope = port.scope();
      if (this.declined) throw new Error('用户已取消安装，请勿在本任务中重试');
      if (question.mode === 'plan' && this.approvedScope === scope && this.approvedId) {
        // Do not present a second plan or claim the user approved new requirements.
        return {
          kind: 'reuse',
          content: JSON.stringify({
            approved: false, approvedPluginId: this.approvedId,
            reply: '未提交新方案。原方案仍有效，请直接用 create_plugin 修复原插件并复测，不扩大范围。',
          }),
        };
      }
      this.invalidatePlan();
      const answer = await port.wait(question);
      const approved = answer?.kind === 'approve' && scope === port.scope();
      if (question.mode === 'plan') this.approvedScope = approved ? scope : undefined;
      const reply = approved ? '已确认方案'
        : answer?.kind === 'reply' ? answer.text
          : answer?.kind === 'approve' ? '平台或权限已变化，方案未确认' : '未回复';
      return {
        kind: 'question', card: { ...question, reply },
        content: JSON.stringify({ approved, reply }),
      };
    }
    if (name !== 'create_plugin' || port.dryRun) return null;
    if (port.permission !== 'full') throw new Error('安装插件需要「完全权限」');
    const scope = port.scope();
    if (this.declined) throw new Error('用户已取消安装，请勿在本任务中重试');
    if (this.approvedScope !== scope) throw new Error('请先用需求卡确认当前平台的实现方案');
    const spec = parsePluginDraft(JSON.parse(argsJson) as unknown);
    if (this.approvedId && this.approvedId !== spec.id) {
      throw new Error(`当前方案仅适用于 ${this.approvedId}，修复时请复用原插件 ID`);
    }
    const answer = await port.wait({ kind: 'draft', name: port.scrub(spec.name), spec });
    if (answer?.kind !== 'install') {
      if (answer?.kind === 'decline') this.declined = true;
      throw new Error(answer?.kind === 'decline' ? '用户取消安装' : '安装确认已结束');
    }
    if (port.scope() !== scope) throw new Error('平台或权限已变化，请重新确认方案');
    // Bind on explicit install consent, including when the install itself fails.
    this.approvedId = spec.id;
    return {
      kind: 'install',
      name: port.scrub(answer.spec.name),
      call: { ...call, function: { name, arguments: JSON.stringify(answer.spec) } },
    };
  }
}
