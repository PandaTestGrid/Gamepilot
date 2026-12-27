/**
 * AI 工具风险判定（本地规则，不调模型）：需要确认的破坏性/持久化/长时间操作。
 * 发送、删除、支付、凭证类能力以后新增工具时，在这里加规则。
 */

export interface ToolRiskAssessment {
  readonly confirm: boolean;
  readonly reason: string;
}

const ALWAYS_CONFIRM: Readonly<Record<string, string>> = {
  write_workflow: '覆盖当前工作流的全部步骤',
  configure_keyboard_mapping: '修改当前游戏键位（会持久保存）',
  run_background_task: '启动后台自动操作（关掉 AI 会话后也会继续跑）',
};

export function assessToolRisk(name: string, argsJson = ''): ToolRiskAssessment {
  if (name === 'create_plugin') {
    let label = '';
    try {
      const parsed = JSON.parse(argsJson || '{}') as { name?: unknown; id?: unknown };
      if (typeof parsed.name === 'string' && parsed.name.trim()) label = parsed.name.trim();
      else if (typeof parsed.id === 'string' && parsed.id.trim()) label = parsed.id.trim();
    } catch {
      // Malformed args still require confirmation; execution will reject them later.
    }
    return {
      confirm: true,
      reason: `安装并启用可执行插件${label ? `「${label}」` : ''}（插件代码拥有本机权限）`,
    };
  }
  const reason = ALWAYS_CONFIRM[name];
  return reason ? { confirm: true, reason } : { confirm: false, reason: '' };
}
