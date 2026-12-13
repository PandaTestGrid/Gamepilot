/**
 * 右侧 AI 会话：消息历史 + 流式回复 + **工具调用循环**（agent）。
 *
 * 模型每一轮可以返回 tool_calls：截屏看画面、读写当前工作流、建工作流、
 * 录模板、控制屏幕；工具执行完把结果（图像作为多模态输入）回给模型继续，
 * 直到给出最终答复。所有工具只操作当前工作区/当前工作流/当前设备。
 */
import { create } from 'zustand';

import {
  AGENT_TOOLS,
  buildAgentContext,
  executeToolCall,
  hasActiveHold,
  releaseActiveHold,
  toolControlsDevice,
  type AgentToolPermission,
} from '@/lib/ai/agent-tools';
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
import { acquireDeviceInput, releaseDeviceInput } from '@/lib/ai/input-guard';
import { useAiModelsStore } from '@/stores/aiModels.store';
import { useDeviceStore } from '@/stores/device.store';

export interface ChatToolView {
  readonly name: string;
  readonly label: string;
  readonly detail?: string;
  readonly image?: string;
  readonly status: 'running' | 'done' | 'error';
}

export interface ChatMessage {
  readonly id: number;
  readonly role: 'user' | 'assistant' | 'tool';
  readonly text: string;
  readonly reasoning: string;
  readonly streaming: boolean;
  readonly error: string | null;
  readonly finishReason?: string | null;
  readonly tool?: ChatToolView;
}

export interface ChatHistoryEntry {
  readonly id: number;
  readonly title: string;
  readonly messages: readonly ChatMessage[];
  readonly updatedAt: number;
}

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
  readonly send: (text: string) => void;
  readonly cancel: () => void;
  readonly clear: () => void;
  readonly handleEvent: (payload: AiChatEventPayload) => void;
}

let nextId = 1;
let listening = false;
let cancelRequested = false;
const pending = new Map<string, (payload: AiChatEventPayload) => void>();

const HISTORY_KEY = 'gamepilot.ai-history.v1';
const MAX_HISTORY = 20;
let nextHistoryId = 1;

function stripForStorage(messages: readonly ChatMessage[]): ChatMessage[] {
  return messages.map((message) =>
    message.tool?.image ? { ...message, tool: { ...message.tool, image: undefined } } : message,
  );
}

function loadHistory(): ChatHistoryEntry[] {
  try {
    const raw = window.localStorage.getItem(HISTORY_KEY);
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      return [];
    }
    const entries = parsed.filter(
      (item): item is ChatHistoryEntry =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as ChatHistoryEntry).id === 'number' &&
        typeof (item as ChatHistoryEntry).title === 'string' &&
        Array.isArray((item as ChatHistoryEntry).messages),
    );
    nextHistoryId = Math.max(0, ...entries.map((item) => item.id)) + 1;
    return entries;
  } catch {
    return [];
  }
}

function saveHistory(entries: readonly ChatHistoryEntry[]): void {
  try {
    window.localStorage.setItem(
      HISTORY_KEY,
      JSON.stringify(entries.map((entry) => ({ ...entry, messages: stripForStorage(entry.messages) }))),
    );
  } catch {
    // 历史存不下不影响当前会话
  }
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
    if (notification.method !== 'ai.chat.event') {
      return;
    }
    useChatStore.getState().handleEvent(notification.params as unknown as AiChatEventPayload);
  }).catch(() => {
    listening = false;
  });
}

export const useChatStore = create<ChatState>()((set, get) => {
  let activeController: AbortController | null = null;

  const patchMessage = (id: number, patch: Partial<ChatMessage>): void => {
    set((state) => ({
      messages: state.messages.map((message) => (message.id === id ? { ...message, ...patch } : message)),
    }));
  };

  const sendTurn = async (
    conversation: AiChatMessageParam[],
    assistantId: number,
    model: { baseUrl: string; apiKey: string; model: string },
  ): Promise<AiChatEventPayload> => {
    ensureListener();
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
        tools: AGENT_TOOLS,
        toolChoice: 'auto',
      });
    } catch (error) {
      pending.delete(requestId);
      const message = error instanceof Error ? error.message : String(error);
      return { requestId, kind: 'error', error: `发送失败：${message}` };
    }
    return done;
  };

  const runAgent = async (text: string): Promise<void> => {
    const model = useAiModelsStore.getState().active();
    if (!model) {
      const id = nextId++;
      set((state) => ({
        messages: [
          ...state.messages,
          {
            id,
            role: 'assistant',
            text: '',
            reasoning: '',
            streaming: false,
            error: '还没有配置 AI 模型：先到「设置 → AI 模型」添加一个 OpenAI 兼容模型。',
          },
        ],
      }));
      return;
    }

    const controller = new AbortController();
    const { signal } = controller;
    activeController = controller;
    const stopped = (): boolean => signal.aborted || cancelRequested;
    // 本次运行占着的设备输入锁：持续移动期间保留，move_stop / 取消 / 结束时释放。
    const inputLock: { deviceId: string | null } = { deviceId: null };
    const userId = nextId++;
    set((state) => ({
      messages: [
        ...state.messages,
        { id: userId, role: 'user', text, reasoning: '', streaming: false, error: null },
      ],
      busy: true,
    }));

    try {
      const history = get()
        .messages.filter(
          (message) =>
            message.role !== 'tool' &&
            !message.error &&
            message.text.trim().length > 0 &&
            message.id !== userId,
        )
        .map((message) => ({ role: message.role, content: message.text }));
      const conversation: AiChatMessageParam[] = [
        {
          role: 'system',
          content: await buildAgentContext(text, useAgentSceneStore.getState().scene),
        },
        ...history,
        { role: 'user', content: text },
      ];
      if (stopped()) {
        return;
      }
      const maxTurns = useAiAgentStore.getState().maxToolTurns;
      for (let turn = 0; turn < maxTurns; turn += 1) {
        if (stopped()) {
          return;
        }
        const assistantId = nextId++;
        set((state) => ({
          messages: [
            ...state.messages,
            { id: assistantId, role: 'assistant', text: '', reasoning: '', streaming: true, error: null },
          ],
        }));
        const done = await sendTurn(conversation, assistantId, model);
        if (stopped()) {
          return;
        }
        if (done.kind === 'error') {
          patchMessage(assistantId, { streaming: false, error: done.error || 'AI 请求失败' });
          set({ activeRequestId: null, streamingId: null });
          return;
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
        if (toolCalls.length === 0 || stopped()) {
          return;
        }
        conversation.push({
          role: 'assistant',
          content: done.content || undefined,
          tool_calls: toolCalls,
        });

        const imageMessages: AiChatMessageParam[] = [];
        for (const call of toolCalls) {
          if (stopped()) {
            return;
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
                tool: { name: call.function.name, label: call.function.name, status: 'running' },
              },
            ],
          }));
          const startedAt = Date.now();
          const toolName = call.function.name;
          const deviceId = useDeviceStore.getState().activeId;
          const controlsDevice = toolControlsDevice(toolName) && Boolean(deviceId);
          // 持续移动（move_start 之后还没 move_stop）期间输入锁留在本次运行手里：
          // move_update/move_stop 沿用不重新申请，其他设备工具必须先把移动停下来。
          const continuingHold =
            hasActiveHold() && (toolName === 'move_update' || toolName === 'move_stop');
          try {
            if (controlsDevice && hasActiveHold() && !continuingHold) {
              throw new Error('还有一次持续移动没有 move_stop：先停下来再执行其他设备操作');
            }
            if (controlsDevice && deviceId && !continuingHold) {
              await acquireDeviceInput(deviceId);
              inputLock.deviceId = deviceId;
            }
            // Cancellation can win while the asynchronous input guard is acquiring.
            // The lock is kept while a hold is active, otherwise released in finally.
            if (stopped()) {
              return;
            }
            if (controlsDevice && useDeviceStore.getState().activeId !== deviceId) {
              throw new Error('当前设备已切换，请在新设备上重新发起操作');
            }
            const outcome = await executeToolCall(call, get().permission, signal);
            if (stopped()) {
              return;
            }
            patchMessage(toolId, {
              streaming: false,
              text: outcome.content,
              tool: {
                name: call.function.name,
                label: outcome.label,
                detail: outcome.detail,
                image: outcome.image,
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
            const message = error instanceof Error ? error.message : String(error);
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
              return;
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
              tool: { name: call.function.name, label: call.function.name, status: 'error' },
            });
            conversation.push({ role: 'tool', tool_call_id: call.id, content: `工具失败：${message}` });
          } finally {
            if (inputLock.deviceId && !hasActiveHold()) {
              releaseDeviceInput(inputLock.deviceId);
              inputLock.deviceId = null;
            }
          }
        }
        if (imageMessages.length > 0) {
          conversation.push(...imageMessages);
        }
      }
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
            error: `工具调用超过 ${maxTurns} 轮，已停下；可以在「设置 → AI 模型 → Agent」调大上限，或把任务拆小一点。`,
          },
        ],
      }));
    } catch (error) {
      if (!stopped()) {
        const message = error instanceof Error ? error.message : String(error);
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
    } finally {
      controller.abort();
      // 会话结束/取消时兜底松开持续移动的手指，避免设备上留一个按住的触点。
      if (hasActiveHold()) {
        await releaseActiveHold();
      }
      if (inputLock.deviceId) {
        releaseDeviceInput(inputLock.deviceId);
        inputLock.deviceId = null;
      }
      // newChat/clear may already have started another run while this one unwinds.
      if (activeController === controller) {
        activeController = null;
        set({ activeRequestId: null, streamingId: null, busy: false });
      }
    }
  };

  const archiveCurrent = (): void => {
    const { messages, history } = get();
    const firstUser = messages.find((message) => message.role === 'user' && message.text.trim());
    if (!firstUser) {
      return;
    }
    const entry: ChatHistoryEntry = {
      id: nextHistoryId++,
      title: firstUser.text.replace(/\s+/g, ' ').slice(0, 40) || '新对话',
      messages: stripForStorage(messages),
      updatedAt: Date.now(),
    };
    const next = [entry, ...history].slice(0, MAX_HISTORY);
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

    setPermission: (permission) => {
      if (permission !== get().permission) {
        get().cancel();
        set({ permission });
      }
    },

    newChat: () => {
      get().cancel();
      useAgentSceneStore.getState().reset();
      archiveCurrent();
      set({ messages: [], activeRequestId: null, streamingId: null, busy: false, subtask: null });
    },

    openConversation: (id) => {
      get().cancel();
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

    send: (text) => {
      const trimmed = text.trim();
      if (!trimmed || get().busy) {
        return;
      }
      if (!useAiModelsStore.getState().active()) {
        const id = nextId++;
        set((state) => ({
          messages: [
            ...state.messages,
            { id, role: 'user', text: trimmed, reasoning: '', streaming: false, error: null },
            {
              id: id + 1,
              role: 'assistant',
              text: '',
              reasoning: '',
              streaming: false,
              error: '还没有配置 AI 模型：先到「设置 → AI 模型」添加一个 OpenAI 兼容模型。',
            },
          ],
        }));
        nextId += 1;
        return;
      }
      cancelRequested = false;
      void runAgent(trimmed);
    },

    cancel: () => {
      cancelRequested = true;
      activeController?.abort();
      const requestId = get().activeRequestId;
      if (requestId) {
        void aiChatCancel(requestId).catch(() => undefined);
        const resolve = pending.get(requestId);
        pending.delete(requestId);
        resolve?.({ requestId, kind: 'error', error: '已停止生成' });
      }
      const streamingId = get().streamingId;
      if (streamingId !== null) {
        patchMessage(streamingId, { streaming: false });
      }
      set((state) => ({
        activeRequestId: null,
        streamingId: null,
        messages: state.messages.map((message) =>
          message.streaming
            ? {
                ...message,
                streaming: false,
                ...(message.tool
                  ? { error: '操作已取消', tool: { ...message.tool, status: 'error' as const } }
                  : {}),
              }
            : message,
        ),
      }));
    },

    clear: () => {
      get().cancel();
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
        patchMessage(streamingId, { streaming: false, error: payload.error || 'AI 请求失败' });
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
