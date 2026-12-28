/**
 * 右侧 AI 会话栏（Cursor 右侧 chat 的位置）。
 *
 * 输入区参考 Cursor：大圆角输入框（发消息 / 创建任务 / 指令），
 * 底部工具条 = ＋会话操作 · 权限（完全权限 / 只读）· 模型切换 · 发送；
 * 右上角不再是关闭 X，而是「历史会话抽屉」——列出之前的对话，点一条恢复。
 */
import {
  ArrowUpRight,
  Bot,
  GitBranch,
  ScanSearch,
  Workflow,
  History,
  Loader2,
  Plus,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';

import { AiModelPicker } from './composer/AiModelPicker';
import { AiComposerMenu } from './composer/AiComposerMenu';
import { CatCompanionPane } from './companion/CatCompanionPane';
import { AiComposerActiveModes } from './composer/AiComposerActiveModes';
import { AiVoiceConversation } from './composer/AiVoiceConversation';
import { AiLiveCall } from './call/AiLiveCall';
import { AiHttpAutomationCall } from './call/AiHttpAutomationCall';
import { useHttpAutomationStore } from '@/stores/httpAutomation.store';
import { useDualBrainStore } from '@/stores/dualBrain.store';
import { startAutomationConversation } from '@/lib/ai/automation-input';
import { AiTaskQueue } from './tasks/AiTaskQueue';
import { AiTaskSendControls } from './tasks/AiTaskSendControls';
import { useSlashCommands, type SlashCommandItem } from './composer/use-slash-commands';
import { MessageView } from './messages/AiChatMessage';
import { useScreenshotAttachment } from './composer/use-screenshot-attachment';
import { IconGhostButton, PanelShell } from '@/layout/shell/PanelShell';
import { ActionModelPanel } from '@/layout/action-model/ActionModelPanel';
import { DemoReviewDialog } from '@/layout/dialogs/DemoReviewDialog';
import { normalizeReasoningEffort, reasoningEffortLabel } from '@/lib/ai/reasoning';
import { filterSlashCommands, matchSlashToken, removeSlashToken } from '@/lib/ai/slash-commands';
import type { AgentTaskMode } from '@/lib/ai/agent-task-scheduler';
import { cn } from '@/lib/utils';
import { useAiModelsStore } from '@/stores/aiModels.store';
import { useChatStore } from '@/stores/chat.store';
import { useUiStore } from '@/stores/ui.store';
import { useVoiceModelStore } from '@/stores/voiceModel.store';
import { useVoiceStore } from '@/stores/voice.store';
import { useLiveVideoStore } from '@/stores/liveVideo.store';
import { useDryRunStore } from '@/stores/dryRun.store';
import { useToastStore } from '@/stores/toast.store';

const SUGGESTIONS = [
  { title: '理解当前模块', prompt: '解释一下当前选中的模块', icon: ScanSearch },
  { title: '排查工作流', prompt: '这个工作流为什么卡住？', icon: GitBranch },
  { title: '搭建签到流程', prompt: '帮我搭一个登录签到工作流', icon: Workflow },
];

const ADD_MENU_ID = 'ai-composer-add-menu';

export { MessageView } from './messages/AiChatMessage';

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
  const activeTask = useChatStore((state) => state.tasks.active);
  const submitTask = useChatStore((state) => state.submitTask);
  const subtask = useChatStore((state) => state.subtask);
  const models = useAiModelsStore((state) => state.models);
  const activeId = useAiModelsStore((state) => state.activeId);
  const setActive = useAiModelsStore((state) => state.setActive);
  const setReasoningEffort = useAiModelsStore((state) => state.setReasoningEffort);
  const recording = useVoiceStore((state) => state.recording);
  const transcribing = useVoiceStore((state) => state.transcribing);
  const liveText = useVoiceStore((state) => state.liveText);
  const finishListening = useVoiceStore((state) => state.stopRecordingAndSend);
  const dryRun = useDryRunStore((state) => state.enabled);
  const toggleDryRun = useDryRunStore((state) => state.toggle);
  const continuous = useVoiceStore((state) => state.continuous);
  const analyser = useVoiceStore((state) => state.analyser);
  const toggleContinuous = useVoiceStore((state) => state.toggleContinuous);
  const realtimeActive = useLiveVideoStore((state) => state.active);
  const httpActive = useHttpAutomationStore((state) => state.active);
  const liveActive = realtimeActive || httpActive;
  const fastSlow = useDualBrainStore((state) => state.enabled);
  const protocol = useVoiceModelStore((state) => state.protocol);
  const realtimeModel = useLiveVideoStore((state) => state.model);
  const [draft, setDraft] = useState('');
  const [pluginMode, setPluginMode] = useState(false);
  const [menuIndex, setMenuIndex] = useState(0);
  const [slashDismissedDraft, setSlashDismissedDraft] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [paneMode, setPaneMode] = useState<'chat' | 'action' | 'cat'>('chat');
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const { screenshot, capturingScreenshot, clearScreenshot, captureScreenshot, handlePaste } =
    useScreenshotAttachment(() => inputRef.current?.focus());
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const addMenuRef = useRef<HTMLDivElement>(null);
  const voiceConversationActive = recording || transcribing || continuous;
  const voiceListening = recording || transcribing;
  // Dictation keeps what is already typed and previews the ongoing recognition after it.
  const composerValue = voiceListening
    ? [draft.trimEnd(), liveText].filter(Boolean).join(' ')
    : draft;
  const slash = useMemo(() => matchSlashToken(draft), [draft]);
  const slashCommands = useSlashCommands(pluginMode, dryRun);
  const slashMatches = useMemo(
    () => slash ? filterSlashCommands(slashCommands, slash.query) : [],
    [slash, slashCommands],
  );
  const menuOpen = Boolean(
    !voiceConversationActive && (
      addMenuOpen || (slash && slashDismissedDraft !== draft && slashMatches.length > 0)
    ),
  );
  const menuItems = addMenuOpen ? slashCommands : slashMatches;
  const menuActiveIndex = menuItems.length ? Math.min(menuIndex, menuItems.length - 1) : 0;

  useEffect(() => {
    const node = listRef.current;
    if (node) {
      node.scrollTop = node.scrollHeight;
    }
  }, [messages, liveActive]);

  useEffect(() => {
    if (!menuOpen) return undefined;
    const closeOutside = (event: PointerEvent): void => {
      const target = event.target as Node | null;
      if (addMenuRef.current?.contains(target)) return;
      if (addMenuOpen) {
        if (addButtonRef.current?.contains(target)) return;
        setAddMenuOpen(false);
        setSlashDismissedDraft(draft);
        return;
      }
      if (inputRef.current?.contains(target)) return;
      setSlashDismissedDraft(draft);
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [addMenuOpen, draft, menuOpen]);

  const closePluginMode = (): void => {
    setPluginMode(false);
    requestAnimationFrame(() => inputRef.current?.focus());
  };
  // Dictation only fills the composer for editing; it never sends or touches screen automation.
  // Subscribe outside React state so each finished transcript is appended exactly once.
  useEffect(() => useVoiceStore.subscribe((state, previous) => {
    if (!state.dictationText || state.dictationText === previous.dictationText) return;
    const text = state.dictationText;
    useVoiceStore.setState({ dictationText: '' });
    setDraft((current) => {
      const base = current.trimEnd();
      return base ? `${base} ${text}` : text;
    });
    requestAnimationFrame(() => inputRef.current?.focus());
  }), []);

  const activeModeChips = (
    <AiComposerActiveModes dryRun={dryRun} onDryRunOff={toggleDryRun}
      onPluginModeOff={pluginMode ? closePluginMode : undefined} />
  );

  const selectComposerCommand = (item: SlashCommandItem): void => {
    const prefix = !addMenuOpen && slash ? removeSlashToken(draft, slash) : draft;
    setAddMenuOpen(false);
    setSlashDismissedDraft(null);
    setMenuIndex(0);

    if (item.kind === 'new-chat') {
      setDraft('');
      clearScreenshot();
      newChat();
      requestAnimationFrame(() => inputRef.current?.focus());
      return;
    }
    if (item.kind === 'plugin-mode') {
      setDraft(prefix);
      setPluginMode(true);
      requestAnimationFrame(() => inputRef.current?.focus());
      return;
    }
    if (item.kind === 'screenshot') {
      setDraft(prefix);
      captureScreenshot();
      return;
    }
    if (item.kind === 'dry-run') {
      setDraft(prefix);
      toggleDryRun();
      requestAnimationFrame(() => inputRef.current?.focus());
      return;
    }
  };

  const submit = (mode: AgentTaskMode = 'queue'): void => {
    if (!draft.trim() && !screenshot) return;
    useVoiceStore.getState().clearDictation();
    const receipt = submitTask({
      text: draft,
      ...(screenshot ? { images: [screenshot] } : {}),
      ...(pluginMode ? { pluginMode: true } : {}),
      targetId: mode === 'queue' ? undefined : activeTask?.id,
    }, mode);
    if (receipt.status === 'rejected') {
      useToastStore.getState().push(receipt.message, undefined, 'error');
      return;
    }
    setDraft('');
    clearScreenshot();
  };

  const activeModel = models.find((item) => item.id === activeId) ?? models[0] ?? null;
  const reasoningEffort = normalizeReasoningEffort(activeModel?.reasoningEffort);
  const startVoiceConversation = (): void => {
    setAddMenuOpen(false);
    toggleContinuous();
  };
  const startLiveCall = (): void => {
    setAddMenuOpen(false);
    useVoiceStore.getState().clearDictation();
    void startAutomationConversation().catch((error: unknown) => useToastStore.getState().push(error instanceof Error ? error.message : String(error)));
  };
  const stats = useMemo(() => {
    const userTurns = messages.filter((message) => message.role === 'user').length;
    const steps = messages.filter((message) => message.role === 'tool').length;
    return { userTurns, steps };
  }, [messages]);

  return (
    <PanelShell
      title={paneMode === 'chat' ? 'AI 会话' : paneMode === 'action' ? '操作模型' : '小猫'}
      actions={
        paneMode === 'chat' && !liveActive ? (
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
      <div
        className="@container relative flex h-full min-h-0 flex-col bg-canvas"
        data-testid="ai-chat-surface"
      >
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
          <button
            type="button"
            onClick={() => setPaneMode('cat')}
            disabled={liveActive}
            className={cn(
              '-mb-px border-b-2 px-2 py-1.5 text-badge transition-colors disabled:cursor-default disabled:opacity-40',
              paneMode === 'cat' ? 'border-brand text-fg' : 'border-transparent text-dim hover:text-fg',
            )}
          >
            小猫
          </button>
        </div>
        {paneMode === 'action' ? (
          <ActionModelPanel />
        ) : httpActive ? (
          <AiHttpAutomationCall />
        ) : realtimeActive ? (
          <AiLiveCall />
        ) : paneMode === 'cat' ? (
          <CatCompanionPane />
        ) : (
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

            <div ref={listRef} className="min-h-0 flex-1 overflow-auto p-3 select-text">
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
                <div className="mx-auto flex w-full max-w-3xl flex-col gap-3">
                  {messages.map((message) => <MessageView key={message.id} message={message} />)}
                </div>
              )}
            </div>

            {/* 会话工具带与消息区使用同一宽度。 */}
            <div
              className="relative mx-auto w-full max-w-[49rem] shrink-0 border-t border-line bg-panel p-2"
              data-testid="ai-chat-composer"
            >
              <AiTaskQueue />
              <div className="rounded-sm border border-line bg-canvas px-2 py-2 focus-within:border-brand/70">
                {capturingScreenshot || screenshot ? (
                  <div className="mb-1.5 flex items-center gap-2">
                    {screenshot ? (
                      <div
                        data-testid="ai-screenshot-attachment"
                        className="relative h-14 w-24 shrink-0 overflow-hidden rounded-md border border-line bg-black/25"
                      >
                        <img
                          src={screenshot}
                          alt="待发送设备截图"
                          className="h-full w-full object-contain"
                        />
                        {capturingScreenshot ? (
                          <span className="absolute inset-0 grid place-items-center bg-canvas/60 text-brand">
                            <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
                          </span>
                        ) : null}
                        <button
                          type="button"
                          aria-label="移除截图"
                          title="移除截图"
                          onClick={() => {
                            clearScreenshot();
                            inputRef.current?.focus();
                          }}
                          className="absolute top-0.5 right-0.5 grid size-4 place-items-center rounded-full border border-line bg-canvas text-dim hover:text-fg focus-visible:outline-1 focus-visible:outline-brand"
                        >
                          <X className="size-2.5" />
                        </button>
                      </div>
                    ) : (
                      <div
                        data-testid="ai-screenshot-loading"
                        className="grid h-14 w-24 shrink-0 place-items-center rounded-md border border-line bg-black/25 text-brand"
                      >
                        <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
                      </div>
                    )}
                  </div>
                ) : null}
                <textarea
                  ref={inputRef}
                  data-testid="ai-chat-input"
                  value={composerValue}
                  readOnly={voiceListening}
                  onPaste={handlePaste}
                  rows={2}
                  placeholder={
                    recording
                      ? '正在听你说话…'
                      : transcribing
                        ? '识别中…'
                        : pluginMode
                          ? '描述要创建的插件…'
                          : '发消息或创建任务，/ 调用指令'
                  }
                  spellCheck={false}
                  aria-autocomplete="list"
                  aria-controls={menuOpen ? ADD_MENU_ID : undefined}
                  onChange={(event) => {
                    setDraft(event.target.value);
                    setMenuIndex(0);
                    setSlashDismissedDraft(null);
                    if (addMenuOpen) setAddMenuOpen(false);
                  }}
                  onKeyDown={(event) => {
                    if (voiceListening) return;
                    if (menuOpen && !addMenuOpen && !event.nativeEvent.isComposing) {
                      if (event.key === 'ArrowDown') {
                        event.preventDefault();
                        setMenuIndex((menuActiveIndex + 1) % menuItems.length);
                        return;
                      }
                      if (event.key === 'ArrowUp') {
                        event.preventDefault();
                        setMenuIndex((menuActiveIndex - 1 + menuItems.length) % menuItems.length);
                        return;
                      }
                      if (event.key === 'Escape') {
                        event.preventDefault();
                        setSlashDismissedDraft(draft);
                        return;
                      }
                      if (event.key === 'Enter' && !event.shiftKey) {
                        event.preventDefault();
                        const item = menuItems[menuActiveIndex];
                        if (item) selectComposerCommand(item);
                        return;
                      }
                    }
                    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                      event.preventDefault();
                      submit();
                    }
                  }}
                  className="max-h-32 min-h-[36px] w-full resize-none bg-transparent text-badge text-fg outline-none placeholder:text-faint"
                />
                <div className="mt-1 flex flex-wrap items-center gap-1.5">
                  {voiceConversationActive ? (
                    <>
                      <AiVoiceConversation
                        recording={recording}
                        transcribing={transcribing}
                        continuous={continuous}
                        busy={busy}
                        analyser={analyser}
                        onStartConversation={startVoiceConversation}
                        onStartDuplex={startLiveCall}
                        onFinishListening={() => void finishListening()}
                        onStopConversation={toggleContinuous}
                      />
                      {activeModeChips}
                    </>
                  ) : (
                    <>
                      <button
                        ref={addButtonRef}
                        type="button"
                        data-testid="ai-composer-add"
                        aria-label="添加"
                        aria-haspopup="menu"
                        aria-expanded={menuOpen}
                        aria-controls={menuOpen ? ADD_MENU_ID : undefined}
                        title="添加"
                        onClick={() => {
                          if (addMenuOpen) {
                            setAddMenuOpen(false);
                            return;
                          }
                          setSlashDismissedDraft(draft);
                          setAddMenuOpen(true);
                          setMenuIndex(0);
                        }}
                        onKeyDown={(event) => {
                          if (!addMenuOpen || !menuItems.length) return;
                          if (event.key === 'ArrowDown') {
                            event.preventDefault();
                            setMenuIndex((menuActiveIndex + 1) % menuItems.length);
                          } else if (event.key === 'ArrowUp') {
                            event.preventDefault();
                            setMenuIndex((menuActiveIndex - 1 + menuItems.length) % menuItems.length);
                          } else if (event.key === 'Enter') {
                            event.preventDefault();
                            const item = menuItems[menuActiveIndex];
                            if (item) selectComposerCommand(item);
                          } else if (event.key === 'Escape') {
                            event.preventDefault();
                            setAddMenuOpen(false);
                          }
                        }}
                        className={cn(
                          'flex size-6 shrink-0 items-center justify-center rounded-full border border-line text-dim hover:bg-raised hover:text-fg',
                          addMenuOpen && 'bg-raised text-fg',
                        )}
                      >
                        <Plus className="size-3.5" />
                      </button>
                      <AiVoiceConversation
                        recording={recording}
                        transcribing={transcribing}
                        continuous={continuous}
                        busy={busy}
                        analyser={analyser}
                        onStartConversation={startVoiceConversation}
                        onStartDuplex={startLiveCall}
                        onFinishListening={() => void finishListening()}
                        onStopConversation={toggleContinuous}
                      />
                      {activeModeChips}
                      <label
                        title="完全权限：自动允许操作确认，可改工作流/控制屏幕；只读：只允许看画面和读取"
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
                      {fastSlow && !pluginMode && protocol === 'realtime' ? (
                        <button type="button" className="ml-auto min-w-0 truncate text-badge text-dim hover:text-fg" onClick={toggleSettings}>
                          {realtimeModel || '未配置双工模型'}
                        </button>
                      ) : models.length > 0 ? (
                        <AiModelPicker
                          models={models}
                          activeId={activeModel?.id ?? null}
                          effort={reasoningEffort}
                          onSelectModel={setActive}
                          onSelectEffort={(effort) => {
                            if (activeModel) {
                              setReasoningEffort(activeModel.id, effort);
                            }
                          }}
                        />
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
                    </>
                  )}
                  <AiTaskSendControls busy={busy || streaming} hasDraft={Boolean(draft.trim() || screenshot)}
                    canSteer={Boolean(activeTask?.steerable && !activeTask.stopping && !activeTask.owner)}
                    taskId={activeTask?.id} submit={submit} stop={cancel} stopLabel={streaming ? '停止生成' : '停止任务'} />
                </div>
              </div>
              {menuOpen ? (
                <AiComposerMenu
                  id={ADD_MENU_ID}
                  menuRef={addMenuRef}
                  items={menuItems}
                  activeIndex={menuActiveIndex}
                  onHover={setMenuIndex}
                  onSelect={selectComposerCommand}
                />
              ) : null}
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
                    {reasoningEffort !== 'auto' ? ` · ${reasoningEffortLabel(reasoningEffort)}` : ''}
                  </span>
                ) : null}
              </div>
            </div>
          </>
        )}
        <DemoReviewDialog />
      </div>
    </PanelShell>
  );
}
