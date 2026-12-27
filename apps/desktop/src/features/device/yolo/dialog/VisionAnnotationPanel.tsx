import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUp, Check, LoaderCircle, Play, ScanSearch, Square, SquarePen, X } from 'lucide-react';
import { ChatMarkdown } from '@/layout/ai/messages/ChatMarkdown';
import { useAiModelsStore } from '@/stores/aiModels.store';
import type { VisionAnnotationChatMessage } from '@/lib/ai/vision-annotation';
import { useVisionPanelWidth } from './use-vision-panel-width';

export function VisionAnnotationPanel({
  messages,
  busy,
  canSend,
  error,
  count,
  onSend,
  onStop,
  onRetry,
  onClose,
  onAdopt,
  onNewSession,
  autoNext = false,
  onAutoNextChange,
  concurrency,
  onConcurrencyChange,
  engine = 'vision',
  onEngineChange,
  yoloeAvailable = false,
  yoloeWarming = false,
  onRunAssist,
  onStopAssist,
  canRunAssist = false,
  assistBusy = false,
  detecting = false,
  detectPending = false,
  canDetect = true,
  detectDisabledReason,
  annotateDisabledReason,
  yoloeLoadFailed = false,
  onToggleDetect,
  yoloeSettings,
  hasNext = false,
  frameIndex,
  progress,
  goal,
  awaitingAnswer = false,
  choices = [],
}: {
  readonly messages: readonly VisionAnnotationChatMessage[];
  readonly busy: boolean;
  readonly canSend: boolean;
  readonly error: string | null;
  readonly count: number;
  readonly onSend: (text: string) => Promise<void>;
  readonly onStop: () => void;
  readonly onRetry?: () => Promise<void>;
  readonly onClose: () => void;
  readonly onAdopt: () => void;
  readonly onNewSession?: () => void;
  readonly autoNext?: boolean;
  readonly onAutoNextChange?: (value: boolean) => void;
  /** 自动批量标注的并发请求数（可选，仅录像帧显示）。 */
  readonly concurrency?: number;
  readonly onConcurrencyChange?: (value: number) => void;
  /** 批量标注使用的引擎；单帧对话始终走视觉模型。 */
  readonly engine?: 'vision' | 'yoloe';
  readonly onEngineChange?: (value: 'vision' | 'yoloe') => void;
  readonly yoloeAvailable?: boolean;
  /** 切到本地 YOLOE 时后台预热模型：加载中禁用开始标注（状态文案在 YoloeAssistPane）。 */
  readonly yoloeWarming?: boolean;
  /** 本地 YOLOE 的批量标注入口（复用数据集侧栏已有的智能标注动作）。 */
  readonly onRunAssist?: () => void;
  readonly onStopAssist?: () => void;
  readonly canRunAssist?: boolean;
  readonly assistBusy?: boolean;
  /** 本地 YOLOE 实时检测是否在跑。 */
  readonly detecting?: boolean;
  /** 实时检测有请求在途（首次要建示例向量，几秒内没反馈会被当成卡死）。 */
  readonly detectPending?: boolean;
  /** 现在能不能开始实时检测（没有示例/标注时禁用，别让人点了才报错）。 */
  readonly canDetect?: boolean;
  readonly detectDisabledReason?: string | null;
  readonly annotateDisabledReason?: string | null;
  readonly yoloeLoadFailed?: boolean;
  readonly onToggleDetect?: () => void;
  /** 本地 YOLOE 的检测参数（在对话框里切换，不放右栏类别）。 */
  readonly yoloeSettings?: ReactNode;
  readonly hasNext?: boolean;
  readonly frameIndex?: number;
  readonly progress?: string;
  readonly goal?: string;
  readonly awaitingAnswer?: boolean;
  readonly choices?: readonly string[];
}): ReactNode {
  const [draft, setDraft] = useState('');
  const end = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const input = useRef<HTMLTextAreaElement>(null);
  const models = useAiModelsStore((state) => state.models);
  const activeId = useAiModelsStore((state) => state.activeId);
  const setActive = useAiModelsStore((state) => state.setActive);
  const model = models.find((item) => item.id === activeId) ?? models[0];
  const resize = useVisionPanelWidth();
  useEffect(() => {
    if (follow.current) end.current?.scrollIntoView?.({ block: 'nearest' });
  }, [messages, busy]);
  const send = (): void => {
    if (!draft.trim() || !canSend || busy || !model) return;
    const text = draft.trim();
    follow.current = true;
    setDraft('');
    void onSend(text);
  };
  return (
    <section
      role="region"
      aria-label="AI 标注对话"
      style={{ width: resize.width }}
      className="relative flex max-w-[60%] min-h-0 shrink-0 flex-col border-r border-line bg-panel"
    >
      <header className="flex h-8 shrink-0 items-center gap-1.5 border-b border-line px-2">
        <h3 className="shrink-0 text-badge font-medium text-fg">AI 标注</h3>
        {engine === 'yoloe' ? (
          <span className="min-w-0 flex-1 truncate text-badge text-dim">本地 YOLOE</span>
        ) : models.length > 1 ? (
          <select
            aria-label="标注模型"
            value={model?.id ?? ''}
            title={model?.model}
            onChange={(event) => {
              onStop();
              setActive(event.target.value);
            }}
            className="h-6 min-w-0 flex-1 truncate rounded-sm border-0 bg-transparent text-badge text-dim focus:outline-none"
          >
            {models.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
        ) : (
          <span className="min-w-0 flex-1 truncate text-badge text-dim" title={model?.model}>
            {model?.label}
          </span>
        )}
        <button
          type="button"
          aria-label="新建标注会话"
          title="新建当前帧会话"
          onClick={() => {
            onStop();
            onNewSession?.();
            setDraft('');
          }}
          className="grid size-6 shrink-0 place-items-center rounded-sm text-dim hover:bg-raised hover:text-fg"
        >
          <SquarePen className="size-3.5" />
        </button>
        <button
          type="button"
          aria-label="关闭 AI 标注对话"
          onClick={onClose}
          className="grid size-6 shrink-0 place-items-center rounded-sm text-dim hover:bg-raised hover:text-fg"
        >
          <X className="size-3.5" />
        </button>
      </header>
      {goal ? (
        <div
          aria-label="当前标注目标"
          className="flex shrink-0 items-center gap-2 border-b border-line bg-raised/40 px-3 py-1.5 text-badge"
        >
          <span className="shrink-0 text-dim">目标</span>
          <span className="min-w-0 flex-1 truncate text-fg" title={goal}>
            {goal}
          </span>
          <span className="shrink-0 text-dim">{busy ? '进行中' : awaitingAnswer ? '待补充' : '可继续'}</span>
        </div>
      ) : null}
      {frameIndex !== undefined ? (
        <div className="flex items-center justify-between border-b border-line px-3 py-1.5 text-badge text-dim">
          <span className="tabular-nums">帧 {frameIndex}</span>
          {!hasNext ? <span>最后一帧</span> : null}
        </div>
      ) : null}
      {frameIndex !== undefined && onEngineChange ? (
        <div
          className="flex shrink-0 gap-1 border-b border-line bg-panel p-1.5"
          role="group"
          aria-label="标注引擎"
          data-testid="vision-engine-switch"
        >
          {([
            ['vision', 'AI 视觉模型'],
            ['yoloe', '本地 YOLOE'],
          ] as const).map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={engine === value}
              disabled={busy}
              onClick={() => onEngineChange(value)}
              title={value === 'yoloe' && !yoloeAvailable ? '切换后先导入 YOLOE 模型才能开始标注' : undefined}
              data-testid={`vision-engine-${value}`}
              className={`h-7 flex-1 rounded-sm text-badge transition-colors disabled:opacity-40 ${
                engine === value ? 'bg-raised text-fg' : 'text-dim hover:text-fg'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      ) : null}
      {yoloeSettings ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">{yoloeSettings}</div>
      ) : (
      <div
        role="log"
        aria-label="标注对话记录"
        aria-live="polite"
        onScroll={(event) => {
          const node = event.currentTarget;
          follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 48;
        }}
        className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-5 text-[12px] leading-6"
      >
        {messages.map((message, index) => message.status === 'streaming' && !message.content ? null : (
          <div
            key={index}
            aria-label={message.role === 'user' ? '你的消息' : 'AI 回复'}
            className={
              message.role === 'user'
                ? 'ml-5 self-end rounded-lg bg-raised px-3 py-2 text-fg'
                : 'pr-2 text-fg'
            }
          >
            {message.frameIndex !== undefined ? (
              <span className="mb-0.5 block text-[10px] leading-4 text-dim">帧 {message.frameIndex}</span>
            ) : null}
            {message.role === 'assistant' ? <ChatMarkdown text={message.content} /> : (
              <span className="whitespace-pre-wrap break-words">{message.content}</span>
            )}
            {message.status === 'streaming' && message.content ? (
              <span aria-label="正在生成" className="inline-block h-3 w-0.5 animate-pulse bg-brand motion-reduce:animate-none" />
            ) : null}
            {message.status === 'stopped' || message.status === 'failed' ? (
              <span className="block text-badge text-dim">{message.status === 'stopped' ? '已停止' : '回复未完成'}</span>
            ) : null}
          </div>
        ))}
        {awaitingAnswer && !busy ? (
          <p role="status" className="text-badge text-brand">
            需要你补充信息
          </p>
        ) : null}
        {awaitingAnswer && choices.length > 0 && !busy ? (
          <div role="group" aria-label="回答 AI 追问" className="flex flex-col gap-1.5">
            {choices.map((choice) => (
              <button
                key={choice}
                type="button"
                disabled={!canSend || !model}
                onClick={() => {
                  void onSend(choice);
                }}
                className="rounded-sm border border-line bg-raised px-2.5 py-1.5 text-left text-[12px] leading-5 text-fg hover:border-brand hover:bg-brand/10 focus-visible:outline focus-visible:outline-brand disabled:opacity-40"
              >
                {choice}
              </button>
            ))}
            <button
              type="button"
              onClick={() => input.current?.focus()}
              className="self-start text-badge text-dim hover:text-fg"
            >
              其他，补充说明
            </button>
          </div>
        ) : null}
        <div ref={end} />
      </div>
      )}
      {error ? (
        <p role="alert" className="px-3 pb-2 text-badge text-failed">
          {error}
          {onRetry ? <button type="button" disabled={busy || !canSend || !model} onClick={() => void onRetry()} className="ml-2 text-brand hover:underline disabled:opacity-40">重试</button> : null}
        </p>
      ) : null}
      {engine !== 'yoloe' && !model ? (
        <p role="status" className="px-3 pb-2 text-badge text-dim">
          请在设置 → AI 模型中配置视觉模型
        </p>
      ) : null}
      <div className="shrink-0 px-3 pb-3 pt-2">
        {frameIndex !== undefined || count > 0 ? (
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            {frameIndex !== undefined && (engine !== 'yoloe' || !onRunAssist) ? (
              <label
                className="flex cursor-pointer items-center gap-1.5 text-badge text-dim"
                title="发送后从当前帧连续标注到末帧（自动采纳）；采纳当前帧只切到下一帧"
              >
                <input
                  type="checkbox"
                  checked={autoNext}
                  onChange={(event) => onAutoNextChange?.(event.target.checked)}
                  className="size-3 accent-[var(--brand)]"
                />
                自动下一个
              </label>
            ) : null}
            {frameIndex !== undefined && onConcurrencyChange && engine !== 'yoloe' ? (
              <label className="flex items-center gap-1.5 text-badge text-dim" title="同时发起的标注请求数（1–16）；被限流时会自动降并发">
                并发
                <input
                  type="number"
                  aria-label="标注并发"
                  min={1}
                  max={16}
                  step={1}
                  value={concurrency ?? 3}
                  onChange={(event) => onConcurrencyChange(Number(event.target.value))}
                  disabled={busy}
                  className="h-5 w-10 rounded-sm border border-line bg-canvas px-1 text-center text-[10px] text-fg disabled:opacity-40"
                />
              </label>
            ) : null}
            {count > 0 ? (
              <button
                type="button"
                disabled={busy || !canSend}
                onClick={onAdopt}
                className="ml-auto flex h-7 items-center gap-1 rounded-sm border border-brand/50 bg-brand/10 px-2 text-badge text-brand hover:bg-brand/15 disabled:opacity-35"
              >
                <Check className="size-3" />
                采纳当前帧 {count} 个
              </button>
            ) : null}
          </div>
        ) : null}
        {engine === 'yoloe' && onRunAssist ? (
          <div className="flex flex-col gap-2">
            {assistBusy || busy ? (
              <span role="status" className="flex min-w-0 items-center gap-1.5 text-[10px] text-dim" title={progress}>
                <LoaderCircle className="size-3 shrink-0 animate-spin motion-reduce:animate-none" />
                <span className="truncate">{progress || '标注中…'}</span>
              </span>
            ) : null}
            {detecting && detectPending ? (
              <span role="status" className="flex min-w-0 items-center gap-1.5 text-[10px] text-dim">
                <LoaderCircle className="size-3 shrink-0 animate-spin motion-reduce:animate-none" />
                检测中…
              </span>
            ) : null}
            {!detecting && !assistBusy && (detectDisabledReason || annotateDisabledReason || yoloeWarming) ? (
              <p
                id="yoloe-action-reason"
                role={yoloeLoadFailed ? 'alert' : 'status'}
                className="whitespace-pre-wrap break-words text-badge text-pending"
              >
                {detectDisabledReason || annotateDisabledReason || 'YOLOE 模型加载中…'}
              </p>
            ) : null}
            {assistBusy ? (
              <button
                type="button"
                data-testid="vision-yoloe-stop"
                onClick={onStopAssist}
                className="flex h-8 w-full items-center justify-center gap-1.5 rounded-sm border border-line text-badge text-fg hover:bg-raised"
              >
                <Square className="size-3.5" />
                停止标注
              </button>
            ) : (
              <div className="flex gap-2">
                <button
                  type="button"
                  data-testid="vision-yoloe-detect"
                  disabled={!detecting && (!canDetect || yoloeWarming || yoloeLoadFailed)}
                  aria-describedby={!detecting && detectDisabledReason ? 'yoloe-action-reason' : undefined}
                  onClick={() => onToggleDetect?.()}
                  title={
                    detecting
                      ? '停止实时检测'
                      : canDetect
                        ? '跟随当前帧持续检测，切帧/播放都会自动更新'
                        : detectDisabledReason || '先框选模板样本或标注，再实时检测'
                  }
                  className="flex h-8 flex-1 items-center justify-center gap-1.5 rounded-sm border border-line bg-canvas text-badge text-fg transition-colors hover:bg-raised disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {detecting ? <Square className="size-3.5" /> : <ScanSearch className="size-3.5" strokeWidth={1.75} />}
                  {detecting ? '停止检测' : '实时检测'}
                </button>
                <button
                  type="button"
                  data-testid="vision-yoloe-start"
                  disabled={!canRunAssist || busy || yoloeWarming || yoloeLoadFailed}
                  aria-describedby={annotateDisabledReason ? 'yoloe-action-reason' : undefined}
                  onClick={() => onRunAssist?.()}
                  title={annotateDisabledReason || '用右栏样本模板从当前帧标注到末帧'}
                  className="flex h-8 flex-1 items-center justify-center gap-1.5 rounded-sm border border-brand/50 bg-canvas text-badge text-brand transition-colors hover:bg-brand/15 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Play className="size-3.5" strokeWidth={1.75} />
                  开始标注
                </button>
              </div>
            )}
          </div>
        ) : (
        <form
          className="rounded-md border border-line bg-canvas p-2 transition-colors focus-within:border-brand/50"
          onSubmit={(event) => {
            event.preventDefault();
            send();
          }}
        >
          <textarea
            ref={input}
            aria-label="AI 标注要求"
            placeholder={awaitingAnswer ? '补充说明或回答 AI 的问题…' : '输入标注要求…'}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key === 'Enter' &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing && event.keyCode !== 229
              ) {
                event.preventDefault();
                send();
              }
            }}
            rows={2}
            maxLength={4000}
            className="block h-10 max-h-24 w-full resize-none border-0 bg-transparent p-0 text-[12px] leading-6 text-fg placeholder:text-dim focus:outline-none focus:ring-0"
          />
          <div className="mt-1 flex items-center justify-between gap-2">
            {busy ? (
              <span role="status" className="flex min-w-0 items-center gap-1.5 text-[10px] text-dim" title={progress}>
                <LoaderCircle className="size-3 shrink-0 animate-spin motion-reduce:animate-none" />
                <span className="truncate">
                  {progress || (messages.some((message) => message.status === 'streaming' && message.content) ? '生成中…' : '思考中…')}
                </span>
              </span>
            ) : <span className="text-[10px] text-dim">Enter 发送 · Shift + Enter 换行</span>}
            {busy ? (
              <button
                type="button"
                onClick={onStop}
                className="flex h-7 items-center gap-1 rounded-sm border border-line px-2 text-badge text-fg hover:bg-raised"
              >
                <Square className="size-3" />
                停止生成
              </button>
            ) : (
              <button
                type="submit"
                disabled={!draft.trim() || !canSend || !model}
                aria-label="发送"
                title="发送（Enter）"
                className="grid size-7 place-items-center rounded-md bg-brand text-canvas transition-colors hover:brightness-110 focus-visible:outline focus-visible:outline-offset-2 focus-visible:outline-brand disabled:bg-raised disabled:text-dim"
              >
                <ArrowUp className="size-4" strokeWidth={2} />
              </button>
            )}
          </div>
        </form>
        )}
      </div>
      <div
        role="separator"
        aria-label="调整 AI 对话宽度"
        aria-orientation="vertical"
        aria-valuenow={resize.width}
        aria-valuemin={220}
        aria-valuemax={560}
        tabIndex={0}
        onPointerDown={resize.onPointerDown}
        onPointerMove={resize.onPointerMove}
        onPointerUp={resize.onPointerUp}
        onPointerCancel={resize.cancel}
        onLostPointerCapture={resize.cancel}
        onKeyDown={(event) => {
          if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            event.preventDefault();
            resize.adjust(event.key === 'ArrowLeft' ? -16 : 16);
          }
        }}
        className="absolute inset-y-0 -right-px z-10 w-px cursor-col-resize touch-none bg-line transition-colors before:absolute before:inset-y-0 before:-left-[3px] before:-right-[3px] before:content-[''] hover:bg-brand focus-visible:bg-brand focus-visible:outline-none"
      />
    </section>
  );
}
