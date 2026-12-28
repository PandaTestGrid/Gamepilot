/**
 * 右侧 AI 会话：消息历史 + 流式回复 + **工具调用循环**（agent）。
 *
 * 模型每一轮可以返回 tool_calls：截屏看画面、读写当前工作流、建工作流、
 * 录模板、控制屏幕；工具执行完把结果（图像作为多模态输入）回给模型继续，
 * 直到给出最终答复。所有工具只操作当前工作区/当前工作流/当前设备。
 */
import { create } from 'zustand';

import {
  agentToolsForDevice,
  buildAgentContext,
  executeToolCall,
  hasActiveHold,
  releaseActiveHold,
  toolControlsDevice,
  toolNeedsInputLock,
  type AgentToolPermission,
} from '@/lib/ai/agent-tools';
import {
  AgentTaskScheduler,
  type AgentTaskInput,
  type AgentTaskMode,
  type AgentTaskOutcome,
  type AgentTaskReceipt,
  type AgentTaskRun,
  type AgentTaskSnapshot,
} from '@/lib/ai/agent-task-scheduler';
import { recentChatHistory } from '@/lib/ai/chat-history-window';
import { permissionAutoConfirms, toolPermissionError } from '@/lib/ai/agent-tool-permissions';
import { conversationHasImages, ensureEgressConsent } from '@/lib/ai/egress-consent';
import { previewToolCall } from '@/lib/ai/dry-run-preview';
import { PLUGIN_MODE_PROMPT } from '@/lib/ai/plugin-tool-defs';
import { PluginAuthoringTurn } from '@/lib/ai/plugin-authoring-turn';
import { isPluginPanelTool, isPluginTool, PluginInteractions, PLUGIN_QUESTION_TOOL, type PluginReply } from '@/lib/ai/plugin-interaction';
import { parseInstantCommand, type InstantCommand } from '@/lib/ai/instant-commands';
import { recordTiming } from '@/lib/ai/latency';
import { redactSecrets } from '@/lib/ai/redact';
import { runInstantWorkflowCommand } from '@/lib/ai/run-instant-workflow-command';
import { setAiCursorOwner } from '@/lib/window/ai-cursor';
import { assessToolRisk } from '@/lib/ai/tool-risk';
import {
  aiChat,
  aiChatCancel,
  onEngineNotification,
  type AiChatEventPayload,
  type AiChatMessageParam,
} from '@/lib/rpc';
import { useAiAgentStore } from '@/stores/aiAgent.store';
import { useAgentAuditStore } from '@/stores/agentAudit.store';
import { useAgentMemoryStore } from '@/stores/agentMemory.store';
import { useAgentSceneStore } from '@/stores/agentScene.store';
import { TurnInput } from '@/lib/ai/turn-input';
import { useAiModelsStore, type AiModelConfig } from '@/stores/aiModels.store';
import { confirmAction } from '@/stores/confirm.store';
import { useDeviceStore } from '@/stores/device.store';
import { useDryRunStore } from '@/stores/dryRun.store';
import { useLibraryStore } from '@/stores/library.store';
import { sessionHandleOrNull } from '@/stores/session/access';
import { archiveChatHistory, loadHistory, saveHistory } from './chat/chat-history';
import type { ChatHistoryEntry, ChatMessage } from './chat/chat-message';
import { pluginPanelContext } from './chat/plugin-panel-context';

export type { ChatHistoryEntry, ChatMessage, ChatToolView } from './chat/chat-message';

interface ChatState {
  readonly messages: readonly ChatMessage[];
  readonly history: readonly ChatHistoryEntry[];
  readonly permission: AgentToolPermission;
  /** 当前子任务（由 set_subtask 工具声明），显示在会话里 */
  readonly subtask: string | null;
  readonly setPermission: (permission: AgentToolPermission) => void;
  readonly newChat: () => void;
  readonly openConversation: (id: number) => void;
  readonly deleteHistory: (id: number) => void;
  readonly activeRequestId: string | null;
  readonly streamingId: number | null;
  readonly busy: boolean;
  readonly tasks: AgentTaskSnapshot;
  readonly submitTask: (input: AgentTaskInput, mode?: AgentTaskMode) => AgentTaskReceipt;
  readonly promoteTask: (id: string) => AgentTaskReceipt;
  readonly removeTask: (id: string) => void;
  readonly resumeTaskQueue: (owner?: string) => string | undefined;
  readonly stopTaskOwner: (owner: string, discard?: boolean) => void;
  readonly send: (text: string, delegated?: boolean) => void;
  /** 实时语音模型委派任务：复用完整 Agent 工具循环，并返回最终文本结果。 */
  readonly delegateTask: (text: string) => Promise<string>;
  readonly cancel: () => void;
  readonly clear: () => void;
  readonly answerPluginCard: (id: number, reply: PluginReply) => boolean;
  readonly handleEvent: (payload: AiChatEventPayload) => void;
}

let nextId = 1;
let listening = false;
const pending = new Map<string, (payload: AiChatEventPayload) => void>();

function redactChatError(text: string): string {
  return redactSecrets(
    text,
    useAiModelsStore.getState().models.map((model) => model.apiKey),
  );
}

function newRequestId(): string {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    return cryptoObj.randomUUID();
  }
  return `ai_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

function ensureListener(): void {
  if (listening) {
    return;
  }
  listening = true;
  void onEngineNotification((notification) => {
    if (
      notification.method === 'safety.stop' ||
      (notification.method === 'safety.interrupt' &&
        (!notification.params.deviceId || notification.params.deviceId === useDeviceStore.getState().activeId) &&
        (notification.params as { reason?: string } | undefined)?.reason === 'manual_input')
    ) {
      const state = useChatStore.getState();
      if (state.busy || state.streamingId !== null || state.tasks.queue.length) {
        state.cancel();
      }
      return;
    }
    if (notification.method !== 'ai.chat.event') {
      return;
    }
    useChatStore.getState().handleEvent(notification.params as unknown as AiChatEventPayload);
  }).catch(() => {
    listening = false;
  });
}

export const useChatStore = create<ChatState>()((set, get) => {
  let activeRunId: string | null = null;
  const pluginInteractions = new PluginInteractions();

  const taskScope = (): string => {
    const devices = useDeviceStore.getState();
    const session = sessionHandleOrNull()?.getState();
    return JSON.stringify([
      devices.activeId, devices.devices.find(({ id }) => id === devices.activeId)?.status,
      useLibraryStore.getState().workspaceRoot, session?.currentWorkflow?.root,
      session?.switchingWorkflow, session?.switchingWorkflowRoot,
      get().permission, useDryRunStore.getState().enabled,
    ]);
  };

  const addUserMessage = (text: string, images: readonly string[] = []): number => {
    const id = nextId++;
    set((state) => ({
      messages: [...state.messages, {
        id,
        role: 'user',
        text,
        ...(images.length ? { images } : {}),
        reasoning: '',
        streaming: false,
        error: null,
      }],
    }));
    return id;
  };

  const patchMessage = (id: number, patch: Partial<ChatMessage>): void => {
    set((state) => ({
      messages: state.messages.map((message) => (message.id === id ? { ...message, ...patch } : message)),
    }));
  };

  const sendTurn = async (
    conversation: AiChatMessageParam[],
    assistantId: number,
    model: {
      baseUrl: string;
      apiKey: string;
      model: string;
      reasoningEffort?: AiModelConfig['reasoningEffort'];
    },
    pluginMode = false,
  ): Promise<AiChatEventPayload> => {
    ensureListener();
    const startedAt = Date.now();
    const requestId = newRequestId();
    set({ activeRequestId: requestId, streamingId: assistantId });
    const done = new Promise<AiChatEventPayload>((resolve) => {
      pending.set(requestId, resolve);
    });
    try {
      await aiChat({
        requestId,
        baseUrl: model.baseUrl,
        apiKey: model.apiKey,
        model: model.model,
        messages: conversation,
        tools: agentToolsForDevice(
          useDeviceStore
            .getState()
            .devices.find((item) => item.id === useDeviceStore.getState().activeId)?.kind,
          pluginMode,
        ),
        toolChoice: 'auto',
        ...(model.reasoningEffort && model.reasoningEffort !== 'auto'
          ? { reasoningEffort: model.reasoningEffort }
          : {}),
      });
    } catch (error) {
      pending.delete(requestId);
      const message = error instanceof Error ? error.message : String(error);
      return { requestId, kind: 'error', error: redactChatError(`发送失败：${message}`) };
    }
    const payload = await done;
    recordTiming('model', Date.now() - startedAt, model.model || '服务端默认模型');
    return payload;
  };

  const runAgent = async (task: AgentTaskRun): Promise<AgentTaskOutcome> => {
    const { text, images = [], pluginMode = false, delegated, signal } = task;
    const cancelled: AgentTaskOutcome = { status: 'cancelled', text: '任务已取消' };
    const model = useAiModelsStore.getState().active();
    set({ subtask: null });
    const userId = addUserMessage(text, images);
    if (!model) {
      const id = nextId++;
      const error = '还没有配置 AI 模型：先到「设置 → AI 模型」添加一个 OpenAI 兼容模型。';
      set((state) => ({
        messages: [
          ...state.messages,
          {
            id,
            role: 'assistant',
            text: '',
            reasoning: '',
            streaming: false,
            error,
          },
        ],
      }));
      return { status: 'failed', text: error };
    }

    const toolController = new AbortController();
    const abortTools = () => toolController.abort();
    signal.addEventListener('abort', abortTools, { once: true });
    if (signal.aborted) abortTools();
    const toolSignal = toolController.signal;
    setAiCursorOwner('chat', get().permission !== 'readonly' && !useDryRunStore.getState().enabled);
    const stopped = (): boolean => signal.aborted;
    const inputLock = new TurnInput(toolSignal);
    const pluginTurn = new PluginAuthoringTurn();
    const pluginDevice = pluginMode ? useDeviceStore.getState().activeId : undefined;

    try {
      const history = recentChatHistory(
        get().messages.filter((message) => message.id !== userId).flatMap((message) => {
          const card = message.tool?.plugin;
          if (!pluginMode || card?.kind !== 'question' || !card.reply || message.tool?.status !== 'done') return [message];
          return [
            { ...message, role: 'assistant' as const, text: card.prompt },
            { ...message, role: 'user' as const, text: card.reply },
          ];
        }),
      );
      const userContent = images.length
        ? [
            ...(text.trim() ? [{ type: 'text', text }] : []),
            ...images.map((image) => ({ type: 'image_url', image_url: { url: image } })),
          ]
        : text;
      const baseContext = await buildAgentContext(text, useAgentSceneStore.getState().scene);
      const conversation: AiChatMessageParam[] = [
        {
          role: 'system',
          content: pluginMode ? `${baseContext}\n\n${PLUGIN_MODE_PROMPT}` : baseContext,
        },
        ...history,
        { role: 'user', content: userContent },
      ];
      if (stopped()) {
        return cancelled;
      }
      const maxTurns = useAiAgentStore.getState().maxToolTurns;
      for (let turn = 0; maxTurns <= 0 || turn < maxTurns; turn += 1) {
        if (stopped()) {
          return cancelled;
        }
        if (task.hasSteering()) {
          pluginTurn.invalidatePlan();
          // End cross-tool holds before replanning; keep the completed tool results in context.
          if (hasActiveHold()) await releaseActiveHold();
          await inputLock.release();
          if (stopped()) return cancelled;
          for (const steering of task.takeSteering()) {
            addUserMessage(steering);
            conversation.push({ role: 'user', content: steering });
          }
        }
        const turnModel = useAiModelsStore.getState().active() ?? model;
        if (conversationHasImages(conversation)) {
          const confirmStarted = Date.now();
          const allowed = await ensureEgressConsent(
            turnModel.baseUrl,
            'screen',
            get().permission,
            task.preflightSignal(),
          );
          recordTiming('confirm', Date.now() - confirmStarted, 'screen');
          if (stopped()) {
            return cancelled;
          }
          if (task.hasSteering()) { turn--; continue; }
          if (!allowed) {
            throw new Error('未允许把画面发送到这个 AI 服务');
          }
        }
        const assistantId = nextId++;
        set((state) => ({
          messages: [
            ...state.messages,
            { id: assistantId, role: 'assistant', text: '', reasoning: '', streaming: true, error: null },
          ],
        }));
        // 会话进行中改模型/推理等级，从下一次模型调用起生效。
        const done = await sendTurn(
          conversation,
          assistantId,
          turnModel,
          pluginMode,
        );
        if (stopped() || done.cancelled) {
          return cancelled;
        }
        if (done.kind === 'error') {
          patchMessage(assistantId, {
            streaming: false,
            error: redactChatError(done.error || 'AI 请求失败'),
          });
          set({ activeRequestId: null, streamingId: null });
          return { status: 'failed', text: redactChatError(done.error || 'AI 请求失败') };
        }
        const current = get().messages.find((message) => message.id === assistantId);
        patchMessage(assistantId, {
          streaming: false,
          finishReason: done.finishReason ?? null,
          text: current?.text || done.content || '',
          reasoning: current?.reasoning || done.reasoning || '',
        });
        set({ activeRequestId: null, streamingId: null });

        const toolCalls = done.toolCalls ?? [];
        if (stopped()) return cancelled;
        if (toolCalls.length === 0) {
          const reply = current?.text || done.content || '';
          if (task.hasSteering()) {
            if (reply) conversation.push({ role: 'assistant', content: reply });
            continue;
          }
          if (done.finishReason === 'length' || done.finishReason === 'content_filter') {
            return { status: 'failed', text: 'AI 回复提前结束' };
          }
          return { status: 'completed', text: reply.trim() || '任务已结束' };
        }
        conversation.push({
          role: 'assistant',
          content: done.content || undefined,
          tool_calls: toolCalls,
        });

        const imageMessages: AiChatMessageParam[] = [];
        const interactiveCall = pluginMode
          ? toolCalls.find((call) => call.function.name === PLUGIN_QUESTION_TOOL)
            ?? toolCalls.find((call) => call.function.name === 'create_plugin')
          : undefined;
        for (const call of toolCalls) {
          if (stopped()) {
            return cancelled;
          }
          const skipStaleTool = (id?: number): void => {
            const content = '未执行：用户更新了任务要求';
            conversation.push({ role: 'tool', tool_call_id: call.id, content });
            if (id !== undefined) patchMessage(id, {
              streaming: false, text: content,
              tool: { name: call.function.name, label: '已跳过', status: 'done' },
            });
          };
          if (task.hasSteering()) {
            skipStaleTool();
            continue;
          }
          if (interactiveCall && call !== interactiveCall) {
            conversation.push({ role: 'tool', tool_call_id: call.id, content: '未执行：请完成当前交互卡，再根据结果单独调用' });
            continue;
          }
          const toolId = nextId++;
          set((state) => ({
            messages: [
              ...state.messages,
              {
                id: toolId,
                role: 'tool',
                text: '',
                reasoning: '',
                streaming: true,
                error: null,
                tool: {
                  name: call.function.name, status: 'running',
                  label: call.function.name === 'create_plugin' ? '准备插件实现'
                    : call.function.name === 'run_plugin' ? '验证插件'
                      : call.function.name,
                },
              },
            ],
          }));
          const startedAt = Date.now();
          const toolName = call.function.name;
          const deviceId = useDeviceStore.getState().activeId;
          const controlsDevice = toolNeedsInputLock(toolName) && Boolean(deviceId);
          try {
            if (pluginMode && (toolControlsDevice(toolName) || isPluginPanelTool(toolName)) && deviceId !== pluginDevice) {
              throw new Error('当前平台已切换，请在新平台重新发起插件任务');
            }
            let actualCall = call;
            let inlineInstall = false;
            if (isPluginTool(toolName)) {
              if (!pluginMode) throw new Error('请先开启插件模式');
              const prepared = await pluginTurn.prepare(call, {
                scope: taskScope,
                scrub: redactChatError,
                permission: get().permission,
                dryRun: useDryRunStore.getState().enabled,
                wait: async (card) => {
                  if (hasActiveHold()) await releaseActiveHold();
                  await inputLock.release();
                  const preflight = task.preflightSignal();
                  if (stopped() || preflight.aborted || task.hasSteering()) return null;
                  setAiCursorOwner('chat', false);
                  const answer = pluginInteractions.wait(toolId, card, preflight);
                  patchMessage(toolId, { tool: { name: toolName, label: toolName, status: 'running', plugin: card } });
                  const reply = await answer;
                  if (!stopped() && useDeviceStore.getState().activeId === pluginDevice) {
                    setAiCursorOwner('chat', get().permission !== 'readonly' && !useDryRunStore.getState().enabled);
                  }
                  return reply;
                },
              });
              if (stopped()) return cancelled;
              if (task.hasSteering()) { skipStaleTool(toolId); continue; }
              if (prepared?.kind === 'question' || prepared?.kind === 'reuse') {
                patchMessage(toolId, {
                  streaming: false,
                  tool: prepared.kind === 'question'
                    ? { name: toolName, label: '插件需求', status: 'done', plugin: prepared.card }
                    : { name: toolName, label: '沿用已确认方案', status: 'done' },
                });
                conversation.push({ role: 'tool', tool_call_id: call.id, content: prepared.content });
                continue;
              }
              if (prepared?.kind === 'install') {
                actualCall = prepared.call;
                inlineInstall = true;
                patchMessage(toolId, {
                  tool: { name: toolName, label: '正在安装插件', status: 'running',
                    plugin: { kind: 'draft', name: prepared.name } },
                });
              }
            }
            const permission = get().permission;
            const permissionError = toolPermissionError(permission, toolName);
            const risk = assessToolRisk(toolName, call.function.arguments);
            // A draft prepared in rehearsal can only preview, even if the switch changes mid-turn.
            const previewOnly = toolName === 'create_plugin' && !inlineInstall;
            if (
              risk.confirm &&
              !inlineInstall &&
              !previewOnly &&
              !permissionAutoConfirms(permission) &&
              !permissionError
            ) {
              const confirmStarted = Date.now();
              const allowed = await confirmAction(
                {
                  title: '确认 AI 操作',
                  message: `AI 想${risk.reason}，允许吗？`,
                  confirmLabel: '允许',
                  cancelLabel: '拒绝',
                  timeoutMs: 60_000,
                },
                task.preflightSignal(),
              );
              recordTiming('confirm', Date.now() - confirmStarted, toolName);
              if (stopped()) {
                return cancelled;
              }
              if (task.hasSteering()) { skipStaleTool(toolId); continue; }
              if (!allowed) {
                throw new Error(`用户拒绝了这次操作（${risk.reason}）`);
              }
            }
            if (previewOnly || useDryRunStore.getState().enabled) {
              const preview = previewToolCall(toolName, call.function.arguments);
              if (preview) {
                const previewDevice = useDeviceStore.getState().activeId;
                if (previewDevice) {
                  useDryRunStore.getState().mark({
                    deviceId: previewDevice,
                    label: preview.label,
                    ...preview.marker,
                  });
                }
                patchMessage(toolId, {
                  streaming: false,
                  text: preview.content,
                  tool: {
                    name: call.function.name,
                    label: '演练',
                    detail: preview.detail,
                    status: 'done',
                  },
                });
                useAgentAuditStore.getState().record({
                  tool: call.function.name,
                  permission: get().permission,
                  ok: true,
                  detail: `演练：${preview.label}`,
                  durationMs: Date.now() - startedAt,
                });
                conversation.push({
                  role: 'tool',
                  tool_call_id: call.id,
                  content: preview.content,
                });
                continue;
              }
            }
            if (previewOnly) throw new Error('安装插件前需要确认实现');
            if (controlsDevice && deviceId) {
              await inputLock.acquire(deviceId, toolName, hasActiveHold());
            }
            // Cancellation can win while the asynchronous input guard is acquiring.
            // The lock is kept while a hold is active, otherwise released in finally.
            if (stopped()) {
              return cancelled;
            }
            if (task.hasSteering()) { skipStaleTool(toolId); continue; }
            if (controlsDevice && useDeviceStore.getState().activeId !== deviceId) {
              throw new Error('当前设备已切换，请在新设备上重新发起操作');
            }
            const panelTool = pluginMode && isPluginPanelTool(toolName);
            const scope = panelTool ? taskScope() : undefined;
            const outcome = await executeToolCall(actualCall, permission, toolSignal, {
              deviceInputOwner: inputLock.owner,
              delegated,
              ...(panelTool ? {
                pluginPanel: pluginPanelContext(get().messages, task.preflightSignal(), () => taskScope() === scope, async () => {
                  if (hasActiveHold()) await releaseActiveHold();
                  await inputLock.release();
                }),
              } : {}),
            });
            if (outcome.touchHeld !== undefined) inputLock.setTouchHeld(outcome.touchHeld);
            recordTiming('tool', Date.now() - startedAt, toolName);
            if (stopped() && outcome.plugin?.kind !== 'installed') {
              return cancelled;
            }
            patchMessage(toolId, {
              streaming: false,
              error: null,
              text: outcome.content,
              tool: {
                name: call.function.name,
                label: outcome.label,
                detail: outcome.detail,
                image: outcome.image,
                plugin: outcome.plugin,
                status: 'done',
              },
            });
            useAgentAuditStore.getState().record({
              tool: call.function.name,
              permission: get().permission,
              ok: true,
              detail: outcome.label,
              durationMs: Date.now() - startedAt,
            });
            if (stopped()) return cancelled;
            conversation.push({ role: 'tool', tool_call_id: call.id, content: outcome.content });
            if (outcome.subtask) {
              set({ subtask: outcome.subtask });
            }
            if (outcome.image) {
              // 图片消息必须等**所有** tool 消息都回完再插：assistant(tool_calls) 后面
              // 紧跟的必须是逐个 tool_call_id 的 tool 消息，中间夹一条 user 会被服务端拒绝。
              imageMessages.push({
                role: 'user',
                content: [
                  { type: 'text', text: '（这是刚截取的当前画面，供你查看；工具已执行）' },
                  { type: 'image_url', image_url: { url: outcome.image } },
                ],
              });
            }
          } catch (error) {
            const message = redactChatError(
              error instanceof Error ? error.message : String(error),
            );
            if (stopped()) {
              if (message.includes('cleanup failed')) {
                useAgentAuditStore
                  .getState()
                  .record({
                    tool: call.function.name,
                    permission: get().permission,
                    ok: false,
                    detail: message,
                    durationMs: Date.now() - startedAt,
                  });
              }
              return cancelled;
            }
            useAgentAuditStore.getState().record({
              tool: call.function.name,
              permission: get().permission,
              ok: false,
              detail: message,
              durationMs: Date.now() - startedAt,
            });
            useAgentMemoryStore.getState().remember(`工具失败:${call.function.name}`, message);
            patchMessage(toolId, {
              streaming: false,
              error: message,
              tool: { name: call.function.name, label: call.function.name, status: 'error',
                plugin: get().messages.find((item) => item.id === toolId)?.tool?.plugin },
            });
            conversation.push({ role: 'tool', tool_call_id: call.id, content: `工具失败：${message}` });
          } finally {
            await inputLock.finishTool(hasActiveHold());
          }
        }
        if (imageMessages.length > 0) {
          conversation.push(...imageMessages);
        }
      }
      const limitMessage = `工具调用超过 ${maxTurns} 轮，已停下；可以在「设置 → AI 模型 → Agent」调大上限，或把任务拆小一点。`;
      if (maxTurns > 0) {
        const limitId = nextId++;
        set((state) => ({
          messages: [
            ...state.messages,
            {
              id: limitId,
              role: 'assistant',
              text: '',
              reasoning: '',
              streaming: false,
              error: limitMessage,
            },
          ],
        }));
      }
      return { status: 'failed', text: limitMessage };
    } catch (error) {
      const message = redactChatError(error instanceof Error ? error.message : String(error));
      if (!stopped()) {
        set((state) => ({
          messages: [
            ...state.messages,
            {
              id: nextId++,
              role: 'assistant',
              text: '',
              reasoning: '',
              streaming: false,
              error: message,
            },
          ],
        }));
      }
      return stopped() ? cancelled : { status: 'failed', text: message };
    } finally {
      signal.removeEventListener('abort', abortTools);
      abortTools();
      // 会话结束/取消时兜底松开持续移动的手指，避免设备上留一个按住的触点。
      if (hasActiveHold()) {
        await releaseActiveHold();
      }
      await inputLock.release();
      // newChat/clear may already have started another run while this one unwinds.
      if (activeRunId === task.id) {
        setAiCursorOwner('chat', false);
        set({ activeRequestId: null, streamingId: null });
      }
    }
  };

  const runInstant = async (command: InstantCommand, task: AgentTaskRun): Promise<AgentTaskOutcome> => {
    const scope = taskScope();
    const { signal } = task;
    addUserMessage(task.text);
    const assistantId = nextId++;
    let result: AgentTaskOutcome;
    try {
      const deviceId = useDeviceStore.getState().activeId;
      if (!deviceId) throw new Error('没有当前设备：先连接一台设备');
      if (command === 'start' && get().permission !== 'full') throw new Error('启动工作流需要完全权限');
      if (command === 'start' && useDryRunStore.getState().enabled) throw new Error('演练模式不启动工作流');
      const text = await runInstantWorkflowCommand(command, deviceId, signal, () => scope === taskScope());
      result = { status: 'completed', text };
    } catch (error) {
      result = { status: 'failed', text: redactChatError(error instanceof Error ? error.message : String(error)) };
    }
    if (signal.aborted) return { status: 'cancelled', text: '任务已取消' };
    const ok = result.status === 'completed';
    set((state) => ({
      messages: [...state.messages, {
        id: assistantId, role: 'assistant', text: ok ? result.text : '',
        reasoning: '', streaming: false, error: ok ? null : result.text,
      }],
    }));
    return result;
  };

  const interruptRequest = (): void => {
    setAiCursorOwner('chat', false);
    const requestId = get().activeRequestId;
    if (requestId) {
      void aiChatCancel(requestId).catch(() => undefined);
      const resolve = pending.get(requestId);
      pending.delete(requestId);
      resolve?.({ requestId, kind: 'error', error: '已停止生成' });
    }
    set((state) => ({
      activeRequestId: null,
      streamingId: null,
      messages: state.messages.map((message) => message.streaming ? {
        ...message,
        streaming: false,
        ...(message.tool ? { error: '操作已取消', tool: { ...message.tool, status: 'error' as const } } : {}),
      } : message),
    }));
  };

  const instantCommand = (input: AgentTaskInput) =>
    input.delegated || input.images?.length || input.pluginMode ? null : parseInstantCommand(input.text);
  const scheduler = new AgentTaskScheduler({
    scope: taskScope,
    execute: (task) => {
      activeRunId = task.id;
      const command = instantCommand(task);
      return command ? runInstant(command, task) : runAgent(task);
    },
    interrupt: interruptRequest,
    changed: (tasks) => set({ tasks, busy: !!tasks.active }),
    errorText: (error) => redactChatError(error instanceof Error ? error.message : String(error)),
  });

  let watchingScope = false;
  const submitTask = (input: AgentTaskInput, mode?: AgentTaskMode): AgentTaskReceipt => {
    if (get().busy && !scheduler.snapshot().active) {
      return { status: 'rejected', message: '其他 AI 会话正在运行' };
    }
    if (!watchingScope) {
      watchingScope = true;
      let previous = taskScope();
      const changed = (): void => {
        const next = taskScope();
        if (next === previous) return;
        previous = next;
        scheduler.scopeChanged();
      };
      useDeviceStore.subscribe(changed);
      useLibraryStore.subscribe(changed);
      useDryRunStore.subscribe(changed);
    }
    ensureListener();
    return scheduler.submit({ ...input, steerable: input.steerable ?? !instantCommand(input) }, mode);
  };

  const archiveCurrent = (): void => {
    const { messages, history } = get();
    const next = archiveChatHistory(messages, history);
    if (!next) return;
    saveHistory(next);
    set({ history: next });
  };

  return {
    messages: [],
    history: loadHistory(),
    permission: 'full',
    subtask: null,
    activeRequestId: null,
    streamingId: null,
    busy: false,
    tasks: scheduler.snapshot(),
    submitTask,
    promoteTask: (id) => scheduler.promote(id),
    removeTask: (id) => scheduler.remove(id),
    resumeTaskQueue: (owner) => scheduler.resume(owner),
    stopTaskOwner: (owner, discard) => scheduler.stop(owner, discard),
    answerPluginCard: (id, reply) => pluginInteractions.answer(id, reply),

    setPermission: (permission) => {
      if (permission !== get().permission) {
        get().cancel();
        set({ permission });
        scheduler.scopeChanged();
      }
    },

    newChat: () => {
      scheduler.reset();
      activeRunId = null;
      useAgentSceneStore.getState().reset();
      archiveCurrent();
      set({ messages: [], activeRequestId: null, streamingId: null, busy: false, subtask: null });
    },

    openConversation: (id) => {
      scheduler.reset();
      activeRunId = null;
      useAgentSceneStore.getState().reset();
      archiveCurrent();
      const entry = get().history.find((item) => item.id === id);
      if (!entry) {
        return;
      }
      const next = get().history.filter((item) => item.id !== id);
      saveHistory(next);
      set({
        messages: entry.messages,
        history: next,
        activeRequestId: null,
        streamingId: null,
        subtask: null,
      });
    },

    deleteHistory: (id) => {
      const next = get().history.filter((item) => item.id !== id);
      saveHistory(next);
      set({ history: next });
    },

    send: (text, delegated = false) => {
      if (text.trim() && !get().busy) submitTask({ text, delegated });
    },

    delegateTask: async (text) => {
      if (!text.trim()) return '任务内容为空';
      if (get().busy) throw new Error('当前 AI 会话正忙，请稍后再试');
      const receipt = submitTask({ text, delegated: true });
      if (receipt.status === 'rejected') throw new Error(receipt.message);
      if (receipt.status === 'steering') throw new Error('委派未启动任务');
      const outcome = await receipt.completion;
      if (outcome.status === 'failed') throw new Error(outcome.text);
      return outcome.text;
    },

    cancel: () => {
      if (!scheduler.snapshot().active) interruptRequest();
      scheduler.stop();
    },

    clear: () => {
      scheduler.reset();
      activeRunId = null;
      set({ messages: [], activeRequestId: null, streamingId: null, busy: false, subtask: null });
    },

    handleEvent: (payload) => {
      const { streamingId, activeRequestId } = get();
      if (payload.requestId !== activeRequestId) {
        return;
      }
      if (payload.kind === 'delta' && streamingId !== null) {
        const content = payload.content ?? '';
        const reasoning = payload.reasoning ?? '';
        if (content || reasoning) {
          set((state) => ({
            messages: state.messages.map((message) =>
              message.id === streamingId
                ? {
                    ...message,
                    text: message.text + content,
                    reasoning: message.reasoning + reasoning,
                  }
                : message,
            ),
          }));
        }
        return;
      }
      if (payload.kind === 'error' && streamingId !== null) {
        patchMessage(streamingId, {
          streaming: false,
          error: redactChatError(payload.error || 'AI 请求失败'),
        });
      }
      if (payload.kind === 'done' && streamingId !== null) {
        patchMessage(streamingId, { streaming: false });
      }
      const resolve = pending.get(payload.requestId);
      pending.delete(payload.requestId);
      resolve?.(payload);
    },
  };
});
