/** Fast device tools executed directly by the realtime duplex model. */
import {
  executeToolCall,
  toolNeedsInputLock,
  type AgentToolPermission,
  type ToolCall,
} from '@/lib/ai/agent-tools';
import { previewToolCall } from '@/lib/ai/dry-run-preview';
import { isLiveDeviceToolName } from '@/lib/ai/live-device-tools';
import { TurnInput } from '@/lib/ai/turn-input';
import { isHeldKeyTool, type LiveHeldKeys } from './live-held-keys';
import { parseTap, type LiveTapGuard } from './live-tap';
import { useAgentAuditStore } from '@/stores/agentAudit.store';
import { useDeviceStore } from '@/stores/device.store';
import { useDryRunStore } from '@/stores/dryRun.store';

const DIRECT_TOOLS = new Set(['tap_screen', 'swipe_screen', 'type_text', 'press_key', 'keyboard_control']);

export function isLiveDirectTool(name: string | undefined): boolean {
  return Boolean(name && (DIRECT_TOOLS.has(name) || isHeldKeyTool(name) || isLiveDeviceToolName(name)));
}

export async function executeLiveDirectTool(input: {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly argumentsJson: string;
  readonly permission: AgentToolPermission;
  readonly signal: AbortSignal;
  readonly tapGuard: LiveTapGuard;
  readonly externalFeedback?: boolean;
  readonly held: LiveHeldKeys;
}): Promise<{ content: string; feedback: string | null }> {
  if (!isLiveDirectTool(input.toolName)) throw new Error(`不支持的实时直控工具：${input.toolName}`);
  if (input.signal.aborted) throw new Error('实时操作已取消');
  const deviceId = useDeviceStore.getState().activeId;
  if (!deviceId) throw new Error('请先连接并选择设备');
  const call: ToolCall = {
    id: input.toolCallId,
    type: 'function',
    function: { name: input.toolName, arguments: input.argumentsJson },
  };
  const startedAt = Date.now();

  if (useDryRunStore.getState().enabled) {
    const preview = previewToolCall(input.toolName, input.argumentsJson);
    if (preview) {
      useDryRunStore.getState().mark({ deviceId, label: preview.label, ...preview.marker });
      useAgentAuditStore.getState().record({
        tool: input.toolName,
        permission: input.permission,
        ok: true,
        detail: `演练：${preview.label}`,
        durationMs: Date.now() - startedAt,
      });
      return { content: JSON.stringify({ status: 'ok', result: preview.content, preview: true }), feedback: '演练：' + preview.label };
    }
  }

  const inputLock = new TurnInput(input.signal);
  let location = '';
  try {
    if (input.permission === 'readonly' && !['release_all', 'get_input_state'].includes(input.toolName)) {
      throw new Error('当前是只读权限，未发送操作');
    }
    if (isHeldKeyTool(input.toolName)) {
      const result = await input.held.apply(deviceId, input.toolName, input.argumentsJson, input.signal);
      const preview = useDryRunStore.getState().enabled;
      useAgentAuditStore.getState().record({
        tool: input.toolName, permission: input.permission, ok: true, detail: result, durationMs: Date.now() - startedAt,
      });
      return {
        content: JSON.stringify({ status: 'ok', result, heldKeys: input.held.keys, preview }),
        feedback: input.held.label ? null : result,
      };
    }
    const heldOwner = input.held.ownerFor(deviceId);
    const tap = input.toolName === 'tap_screen' ? parseTap(deviceId, input.argumentsJson) : null;
    if (tap) location = `(${tap.x}, ${tap.y}) `;
    if (!heldOwner && toolNeedsInputLock(input.toolName)) {
      await inputLock.acquire(deviceId, input.toolName, false);
    }
    const verify = tap && !input.externalFeedback ? await input.tapGuard.prepare(tap) : null;
    if (input.signal.aborted) throw new Error('实时操作已取消');
    if (useDeviceStore.getState().activeId !== deviceId) throw new Error('当前设备已切换，已停止本次操作');
    const outcome = await executeToolCall(call, input.permission, input.signal, {
      deviceInputOwner: heldOwner ?? inputLock.owner,
    });
    if (input.externalFeedback && tap && (JSON.parse(input.argumentsJson) as { clicks?: number }).clicks === 2) {
      if (input.signal.aborted || useDeviceStore.getState().activeId !== deviceId) throw new Error('双击已中断');
      await executeToolCall(call, input.permission, input.signal, { deviceInputOwner: heldOwner ?? inputLock.owner });
    }
    const observation = verify ? await verify(input.signal) : null;
    useAgentAuditStore.getState().record({
      tool: input.toolName,
      permission: input.permission,
      ok: true,
      detail: observation?.detail ?? outcome.label,
      durationMs: Date.now() - startedAt,
    });
    return {
      content: JSON.stringify(observation?.response ?? { status: 'ok', result: outcome.content, action: outcome.label }),
      feedback: observation?.feedback ?? null,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    useAgentAuditStore.getState().record({
      tool: input.toolName,
      permission: input.permission,
      ok: false,
      detail: location + message,
      durationMs: Date.now() - startedAt,
    });
    throw error;
  } finally {
    await inputLock.finishTool(false);
  }
}
