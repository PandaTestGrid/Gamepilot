/**
 * 右侧 AI 会话栏（Cursor 右侧 chat 的位置）。
 *
 * 输入区参考 Cursor：大圆角输入框（发消息 / 创建任务 / 指令 / @ 文件或对话），
 * 底部工具条 = ＋新对话 · 权限（完全权限 / 只读）· 模型切换 · 发送；
 * 右上角不再是关闭 X，而是「历史会话抽屉」——列出之前的对话，点一条恢复。
 */
import {
  ArrowUpRight,
  Bot,
  GitBranch,
  ScanSearch,
  Workflow,
  ChevronDown,
  ChevronRight,
  History,
  Loader2,
  Plus,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';

import { ChatMarkdown } from '@/layout/ai/ChatMarkdown';
import { IconGhostButton, PanelShell } from '@/layout/shell/PanelShell';
import { ActionModelPanel } from '@/layout/action-model/ActionModelPanel';
import { DemoReviewDialog } from '@/layout/dialogs/DemoReviewDialog';
import { cn } from '@/lib/utils';
import { useAiModelsStore } from '@/stores/aiModels.store';
import { useChatStore, type ChatMessage } from '@/stores/chat.store';
import { useUiStore } from '@/stores/ui.store';

const SUGGESTIONS = [
  { title: '理解当前模块', prompt: '解释一下当前选中的模块', icon: ScanSearch },
  { title: '排查工作流', prompt: '这个工作流为什么卡住？', icon: GitBranch },
  { title: '搭建签到流程', prompt: '帮我搭一个登录签到工作流', icon: Workflow },
];

function ThinkingBlock({
  text,
  streaming,
}: {
  readonly text: string;
  readonly streaming: boolean;
}): ReactNode {
  const [open, setOpen] = useState(streaming);
  if (!text) {
    return null;
  }
  return (
    <div className="mb-1.5 rounded-sm border border-line/70 bg-canvas/40">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center gap-1 px-1.5 py-1 text-left text-[10px] text-faint hover:text-dim"
      >
        {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
        思考过程
        {streaming ? <span className="ml-1 animate-pulse text-brand">…</span> : null}
      </button>
      {open ? (
        <p className="max-h-48 overflow-auto whitespace-pre-wrap border-t border-line/60 px-2 py-1.5 text-[10px] leading-relaxed text-faint">
          {text}
        </p>
      ) : null}
    </div>
  );
}

function fieldText(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

function ToolView({ message }: { readonly message: ChatMessage }): ReactNode {
  const [expanded, setExpanded] = useState(false);
  const tool = message.tool;
  if (!tool) {
    return null;
  }
  const text = message.text;
  let parsed: { steps?: unknown[]; recognizers?: unknown[] } | null = null;
  if (tool.name === 'read_workflow' && text.trim().startsWith('{')) {
    try {
      const raw = JSON.parse(text) as { steps?: unknown[]; recognizers?: unknown[] };
      parsed = { steps: Array.isArray(raw.steps) ? raw.steps : [], recognizers: raw.recognizers ?? [] };
    } catch {
      parsed = null;
    }
  }
  const expandable = !tool.image && text.length > 160;
  const bodyClass = expanded ? 'max-h-72' : 'max-h-28';

  return (
    <div
      data-testid="ai-tool-card"
      className="mr-2 min-w-0 rounded-sm border border-line bg-panel px-2 py-1.5 text-[11px]"
    >
      <div className="flex items-center gap-1.5 text-dim">
        {tool.status === 'running' ? (
          <Loader2 className="size-3 animate-spin text-brand" />
        ) : (
          <Wrench className="size-3 shrink-0 text-brand" />
        )}
        <span className="min-w-0 truncate text-fg">{tool.label}</span>
        {tool.detail ? (
          <span className="min-w-0 truncate text-[10px] text-faint">· {tool.detail}</span>
        ) : null}
        <span className="flex-1" />
        {tool.status === 'error' ? <span className="text-failed">失败</span> : null}
      </div>
      {tool.image ? (
        <div className="mt-1.5 overflow-hidden rounded-sm border border-line/70 bg-black/20">
          <img src={tool.image} alt="设备画面截图" className="max-h-52 w-full object-contain" />
        </div>
      ) : text && tool.status !== 'running' ? (
        parsed ? (
          <div
            className={`mt-1 overflow-auto rounded-sm border border-line/60 bg-black/15 p-1.5 ${bodyClass}`}
          >
            <p className="mb-1 text-[10px] text-faint">
              步骤 {parsed.steps?.length ?? 0} 个 · 识别器 {parsed.recognizers?.length ?? 0} 个
            </p>
            <div className="space-y-0.5">
              {(parsed.steps ?? []).map((item, index) => {
                const step = (item ?? {}) as {
                  id?: unknown;
                  type?: unknown;
                  params?: Record<string, unknown>;
                };
                const rec = step.params?.rec;
                return (
                  <div key={`${String(step.id)}-${index}`} className="flex items-center gap-1.5 text-[10px]">
                    <span className="w-4 shrink-0 text-right font-mono text-faint">{index + 1}</span>
                    <span className="shrink-0 font-mono text-brand">{fieldText(step.type) || '?'}</span>
                    <span className="min-w-0 truncate text-dim">{fieldText(step.id)}</span>
                    {rec ? (
                      <span className="min-w-0 truncate text-faint">· rec: {fieldText(rec)}</span>
                    ) : null}
                  </div>
                );
              })}
            </div>
            {(parsed.recognizers?.length ?? 0) > 0 ? (
              <div className="mt-1.5 flex flex-wrap gap-1">
                {(parsed.recognizers ?? []).map((label) => (
                  <span key={String(label)} className="rounded-sm bg-raised px-1 text-[10px] text-dim">
                    {String(label)}
                  </span>
                ))}
              </div>
            ) : null}
          </div>
        ) : (
          <pre
            className={`mt-1 overflow-auto rounded-sm border border-line/60 bg-black/15 p-1.5 text-[10px] whitespace-pre-wrap break-words text-faint ${bodyClass}`}
          >
            {text}
          </pre>
        )
      ) : null}
      {expandable ? (
        <button
          type="button"
          onClick={() => setExpanded((value) => !value)}
          className="mt-1 text-[10px] text-brand hover:underline"
        >
          {expanded ? '收起' : '展开全部'}
        </button>
      ) : null}
      {message.error ? <p className="mt-1 text-[10px] leading-snug text-failed">{message.error}</p> : null}
    </div>
  );
}

export function MessageView({ message }: { readonly message: ChatMessage }): ReactNode {
  if (message.role === 'tool') {
    return <ToolView message={message} />;
  }
  if (message.role === 'user') {
    return (
      <div className="ml-8 rounded-sm bg-active/60 px-2.5 py-1.5 text-[11px] leading-snug whitespace-pre-wrap text-fg">
        {message.text}
      </div>
    );
  }
  return (
    <div className="mr-1 rounded-sm border border-line bg-panel/60 px-2.5 py-1.5">
      <ThinkingBlock text={message.reasoning} streaming={message.streaming} />
      {message.text ? (
        <ChatMarkdown text={message.text} />
      ) : message.streaming ? (
        <span className="inline-flex items-center gap-1 text-[11px] text-faint">
          <span className="size-1.5 animate-pulse rounded-full bg-brand" />
          思考中…
        </span>
      ) : null}
      {message.streaming && message.text ? (
        <span className="ml-0.5 inline-block h-3 w-0.5 animate-pulse bg-brand align-text-bottom" />
      ) : null}
      {message.error ? <p className="mt-1 text-[11px] leading-snug text-failed">{message.error}</p> : null}
    </div>
  );
}

export function AiChatPane(): ReactNode {
  const toggleSettings = useUiStore((state) => state.toggleSettings);
  const messages = useChatStore((state) => state.messages);
  const history = useChatStore((state) => state.history);
  const send = useChatStore((state) => state.send);
  const cancel = useChatStore((state) => state.cancel);
  const newChat = useChatStore((state) => state.newChat);
  const openConversation = useChatStore((state) => state.openConversation);
  const deleteHistory = useChatStore((state) => state.deleteHistory);
  const permission = useChatStore((state) => state.permission);
  const setPermission = useChatStore((state) => state.setPermission);
  const streaming = useChatStore((state) => state.streamingId !== null);
  const busy = useChatStore((state) => state.busy);
  const subtask = useChatStore((state) => state.subtask);
  const models = useAiModelsStore((state) => state.models);
  const activeId = useAiModelsStore((state) => state.activeId);
  const setActive = useAiModelsStore((state) => state.setActive);
  const [draft, setDraft] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);
  const [paneMode, setPaneMode] = useState<'chat' | 'action'>('chat');
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const node = listRef.current;
    if (node) {
      node.scrollTop = node.scrollHeight;
    }
  }, [messages]);

  const submit = (): void => {
    if (busy) {
      return;
    }
    send(draft);
    setDraft('');
  };

  const activeModel = models.find((item) => item.id === activeId) ?? models[0] ?? null;
  const stats = useMemo(() => {
    const userTurns = messages.filter((message) => message.role === 'user').length;
    const steps = messages.filter((message) => message.role === 'tool').length;
    return { userTurns, steps };
  }, [messages]);

  return (
    <PanelShell
      title={paneMode === 'chat' ? 'AI 会话' : '操作模型'}
      actions={
        paneMode === 'chat' ? (
          <>
            <IconGhostButton
              label="历史会话"
              title="历史会话"
              active={historyOpen}
              onClick={() => setHistoryOpen((value) => !value)}
            >
              <History className="size-3.5" />
            </IconGhostButton>
            <IconGhostButton label="新建对话" title="新建对话" onClick={newChat}>
              <Plus className="size-3.5" />
            </IconGhostButton>
          </>
        ) : undefined
      }
    >
      <div className="@container relative flex h-full min-h-0 flex-col bg-canvas" data-testid="ai-chat-surface">
        <div className="flex shrink-0 items-center gap-1 border-b border-line bg-panel px-2">
          <button
            type="button"
            onClick={() => setPaneMode('chat')}
            className={cn(
              '-mb-px border-b-2 px-2 py-1.5 text-badge transition-colors',
              paneMode === 'chat' ? 'border-brand text-fg' : 'border-transparent text-dim hover:text-fg',
            )}
          >
            会话
          </button>
          <button
            type="button"
            onClick={() => setPaneMode('action')}
            className={cn(
              '-mb-px border-b-2 px-2 py-1.5 text-badge transition-colors',
              paneMode === 'action' ? 'border-brand text-fg' : 'border-transparent text-dim hover:text-fg',
            )}
          >
            操作模型
          </button>
        </div>
        {paneMode === 'chat' ? (
          <>
            {historyOpen ? (
              <>
                <div
                  className="absolute inset-0 z-10 bg-black/30"
                  onClick={() => setHistoryOpen(false)}
                  role="presentation"
                />
                <div
                  data-testid="ai-history-drawer"
                  className="absolute inset-y-0 left-0 z-20 flex w-60 flex-col border-r border-line bg-panel shadow-xl"
                >
                  <div className="flex h-7 shrink-0 items-center gap-1 border-b border-line px-2 text-badge text-dim">
                    <History className="size-3" />
                    历史会话
                    <span className="flex-1" />
                    <button
                      type="button"
                      aria-label="关闭历史会话"
                      onClick={() => setHistoryOpen(false)}
                      className="flex size-5 items-center justify-center rounded-sm text-dim hover:bg-raised hover:text-fg"
                    >
                      <X className="size-3" />
                    </button>
                  </div>
                  <div className="min-h-0 flex-1 overflow-auto p-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        newChat();
                        setHistoryOpen(false);
                      }}
                      className="mb-1 flex w-full items-center gap-1.5 rounded-sm border border-dashed border-line px-2 py-1.5 text-left text-[11px] text-dim hover:border-brand/40 hover:text-fg"
                    >
                      <Plus className="size-3" />
                      新对话
                    </button>
                    {history.length === 0 ? (
                      <p className="px-2 py-3 text-center text-[10px] text-faint">还没有历史会话</p>
                    ) : (
                      history.map((entry) => (
                        <div
                          key={entry.id}
                          className="group flex items-center gap-1 rounded-sm hover:bg-raised"
                        >
                          <button
                            type="button"
                            onClick={() => {
                              openConversation(entry.id);
                              setHistoryOpen(false);
                            }}
                            className="min-w-0 flex-1 px-2 py-1.5 text-left"
                          >
                            <p className="truncate text-[11px] text-fg">{entry.title}</p>
                            <p className="text-[10px] text-faint">
                              {entry.messages.length} 条 · {new Date(entry.updatedAt).toLocaleTimeString()}
                            </p>
                          </button>
                          <button
                            type="button"
                            aria-label={`删除历史会话 ${entry.title}`}
                            onClick={() => deleteHistory(entry.id)}
                            className="mr-1 flex size-5 shrink-0 items-center justify-center rounded-sm text-faint hover:text-failed"
                          >
                            <Trash2 className="size-3" />
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </>
            ) : null}

            <div ref={listRef} className="min-h-0 flex-1 space-y-2 overflow-auto p-2.5 select-text">
              {messages.length === 0 ? (
                <div className="flex min-h-full flex-col justify-center px-3 py-8">
                  <div className="mx-auto w-full max-w-[300px]">
                    <div className="mb-5 flex size-9 items-center justify-center rounded-lg border border-brand/20 bg-brand/10 text-brand">
                      <Sparkles className="size-[18px]" strokeWidth={1.5} />
                    </div>
                    <h2 className="text-[18px] font-semibold tracking-tight text-fg">
                      {activeModel ? '从一个想法开始' : '连接你的 AI 助手'}
                    </h2>
                    <p className="mt-2 text-[12px] leading-6 text-dim">
                      {activeModel
                        ? '看画面、理清逻辑，把想法变成能运行的工作流。'
                        : '添加一个 OpenAI 兼容模型，开始分析画面和搭建工作流。'}
                    </p>
                    {activeModel ? (
                      <>
                        <div className="mt-6 flex flex-col gap-1 border-y border-line/70 py-2">
                          {SUGGESTIONS.map(({ title, prompt, icon: Icon }) => (
                            <button
                              key={prompt}
                              type="button"
                              title={prompt}
                              onClick={() => send(prompt)}
                              className="group flex min-h-10 w-full items-center gap-3 rounded-sm px-2 text-left text-[12px] text-dim transition-colors hover:bg-raised hover:text-fg focus-visible:outline-1 focus-visible:outline-brand"
                            >
                              <Icon
                                className="size-3.5 shrink-0 text-faint transition-colors group-hover:text-brand"
                                strokeWidth={1.5}
                              />
                              <span className="min-w-0 flex-1">{title}</span>
                              <ArrowUpRight className="size-3 shrink-0 text-faint transition-colors group-hover:text-brand" />
                            </button>
                          ))}
                        </div>
                        <div className="mt-4 flex min-w-0 items-center gap-2 text-[10px] text-faint">
                          <span className="size-1 shrink-0 rounded-full bg-brand/70" aria-hidden="true" />
                          <span className="truncate" title={activeModel.label}>
                            {activeModel.label}
                          </span>
                        </div>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={toggleSettings}
                        className="mt-6 inline-flex h-8 items-center gap-2 rounded-sm border border-brand/30 bg-brand/10 px-3 text-[12px] text-brand hover:bg-brand/20 focus-visible:outline-1 focus-visible:outline-brand"
                      >
                        添加模型 <ArrowUpRight className="size-3" />
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                messages.map((message) => <MessageView key={message.id} message={message} />)
              )}
            </div>

            {/* Cursor 式输入区：一个大圆角框，底部工具条 */}
            <div className="shrink-0 border-t border-line bg-panel p-2" data-testid="ai-chat-composer">
              <div className="rounded-sm border border-line bg-canvas px-2 py-1.5 focus-within:border-brand/70">
                <textarea
                  data-testid="ai-chat-input"
                  value={draft}
                  rows={2}
                  placeholder="发消息或创建任务，/ 调用指令"
                  spellCheck={false}
                  onChange={(event) => setDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.shiftKey) {
                      event.preventDefault();
                      submit();
                    }
                  }}
                  className="max-h-32 min-h-[36px] w-full resize-none bg-transparent text-badge text-fg outline-none placeholder:text-faint"
                />
                <div className="mt-1 flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="ai-new-chat"
                    aria-label="新对话"
                    title="新对话"
                    onClick={() => newChat()}
                    className="flex size-6 shrink-0 items-center justify-center rounded-full border border-line text-dim hover:bg-raised hover:text-fg"
                  >
                    <Plus className="size-3.5" />
                  </button>
                  <label
                    title="完全权限：可改工作流/控制屏幕；只读：只允许看画面和读取"
                    className="flex shrink-0 items-center gap-1 rounded-full border border-line px-1.5 py-0.5 text-[10px] text-dim"
                  >
                    <ShieldCheck className="size-3 shrink-0" />
                    <select
                      data-testid="ai-permission"
                      aria-label="权限"
                      value={permission}
                      onChange={(event) => {
                        const next = event.target.value;
                        setPermission(
                          next === 'readonly' ? 'readonly' : next === 'control' ? 'control' : 'full',
                        );
                      }}
                      className="max-w-[4.5rem] min-w-0 bg-transparent text-[10px] text-dim outline-none"
                    >
                      <option value="readonly">只读</option>
                      <option value="control">控制</option>
                      <option value="full">完全权限</option>
                    </select>
                  </label>
                  {models.length > 0 ? (
                    <span className="ml-auto flex min-w-0 max-w-[9rem] items-center">
                      <select
                        data-testid="ai-model-select"
                        aria-label="切换模型"
                        title={activeModel?.label}
                        value={activeModel?.id ?? ''}
                        onChange={(event) => setActive(event.target.value)}
                        className="w-full min-w-0 truncate rounded-sm border border-line bg-canvas px-1 py-0.5 text-[10px] text-dim focus:border-brand focus:outline-none"
                      >
                        {models.map((model) => (
                          <option key={model.id} value={model.id}>
                            {model.label}
                          </option>
                        ))}
                      </select>
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={toggleSettings}
                      className="ml-auto shrink-0 text-[10px] text-pending hover:text-fg"
                      title="到「设置 → AI 模型」添加模型"
                    >
                      未配置模型
                    </button>
                  )}
                  {streaming ? (
                    <button
                      type="button"
                      data-testid="ai-chat-stop"
                      aria-label="停止生成"
                      title="停止生成"
                      onClick={cancel}
                      className="flex size-7 shrink-0 items-center justify-center rounded-full border border-line text-dim hover:text-fg"
                    >
                      <Square className="size-3 fill-current" strokeWidth={1.75} />
                    </button>
                  ) : (
                    <button
                      type="button"
                      data-testid="ai-chat-send"
                      aria-label="发送"
                      disabled={!draft.trim()}
                      onClick={submit}
                      className="flex size-7 shrink-0 items-center justify-center rounded-full bg-brand text-[#0b0d12] hover:opacity-90 disabled:opacity-40"
                    >
                      <Send className="size-3.5" strokeWidth={2} />
                    </button>
                  )}
                </div>
              </div>
              <div className="mt-1 flex items-center gap-2 overflow-hidden px-1 text-[10px] whitespace-nowrap text-faint">
                <Bot className="size-3 shrink-0" />
                <span className="shrink-0">
                  {stats.userTurns} 轮 · {stats.steps} 步
                </span>
                {subtask ? (
                  <span
                    className="min-w-0 max-w-[9rem] truncate rounded-sm bg-brand/15 px-1 text-brand"
                    title={`子任务：${subtask}`}
                  >
                    子任务：{subtask}
                  </span>
                ) : null}
                <span className="ml-auto shrink-0" />
                <span className="hidden shrink-0 @[300px]:inline">Enter 发送 · Shift+Enter 换行</span>
                {activeModel ? (
                  <span className="hidden max-w-[9rem] shrink-0 truncate @[380px]:inline">
                    · {activeModel.model || '服务端默认模型'}
                  </span>
                ) : null}
              </div>
            </div>
          </>
        ) : (
          <ActionModelPanel />
        )}
        <DemoReviewDialog />
      </div>
    </PanelShell>
  );
}
