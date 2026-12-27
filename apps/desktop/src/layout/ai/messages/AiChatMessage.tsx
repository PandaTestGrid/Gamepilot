/** Shared chat transcript rows, independent of the chat pane and its composer. */
import { ChevronDown, ChevronRight, Loader2, Sparkles, Wrench } from 'lucide-react';
import { useState, type ReactNode } from 'react';

import type { ChatMessage } from '@/stores/chat.store';
import { AiPluginCard } from '../plugins/AiPluginCard';
import { ChatMarkdown } from './ChatMarkdown';

function ThinkingBlock({
  text,
  streaming,
}: {
  readonly text: string;
  readonly streaming: boolean;
}): ReactNode {
  const [open, setOpen] = useState(false);
  if (!text) {
    return null;
  }
  return (
    <div className="min-w-0">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex min-h-6 w-fit items-center gap-1 rounded-sm px-1 text-left text-badge text-dim hover:bg-raised hover:text-fg focus-visible:outline-1 focus-visible:outline-brand"
      >
        {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
        思考过程
        {streaming ? <span className="ml-1 animate-pulse text-brand">…</span> : null}
      </button>
      {open ? (
        <p className="mb-2 max-h-40 overflow-auto border-l border-line py-1 pl-2 text-badge leading-relaxed whitespace-pre-wrap break-words text-dim">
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
      className="min-w-0 border border-line bg-panel px-2 py-2 text-badge"
    >
      <div className="flex items-center gap-1.5 text-dim">
        {tool.status === 'running' ? (
          <Loader2 className="size-3 animate-spin text-dim motion-reduce:animate-none" />
        ) : (
          <Wrench className="size-3 shrink-0 text-dim" />
        )}
        <span className="min-w-0 truncate text-fg">{tool.label}</span>
        {tool.detail ? (
          <span className="min-w-0 truncate text-[10px] text-faint">· {tool.detail}</span>
        ) : null}
        <span className="flex-1" />
        {tool.status === 'error' ? <span className="text-failed">失败</span> : null}
      </div>
      {tool.image ? (
        <div className="mt-2 overflow-hidden border border-line bg-canvas">
          <img src={tool.image} alt="设备画面截图" className="max-h-52 w-full object-contain" />
        </div>
      ) : text && tool.status !== 'running' ? (
        parsed ? (
          <div
            className={`mt-1 overflow-auto border border-line bg-canvas p-2 ${bodyClass}`}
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
            className={`mt-1 overflow-auto border border-line bg-canvas p-2 text-badge whitespace-pre-wrap break-words text-dim ${bodyClass}`}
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
    if (message.tool?.plugin) {
      return <AiPluginCard id={message.id} card={message.tool.plugin} status={message.tool.status} error={message.error} />;
    }
    return <ToolView message={message} />;
  }
  if (message.role === 'user') {
    return (
      <div className="ml-auto w-fit max-w-[88%] space-y-2 rounded-sm border border-line bg-raised px-3 py-2 text-body leading-relaxed text-fg">
        {message.images?.length ? (
          <div className="space-y-1.5">
            {message.images.map((image, index) => (
              <div
                key={`${message.id}-shot-${index}`}
                className="overflow-hidden border border-line bg-canvas"
              >
                <img
                  src={image}
                  alt="随消息发送的截图"
                  className="max-h-40 w-full object-contain"
                />
              </div>
            ))}
          </div>
        ) : null}
        {message.text ? <p className="whitespace-pre-wrap break-words">{message.text}</p> : null}
      </div>
    );
  }
  return (
    message.text || message.reasoning || message.streaming || message.error ? (
      <article aria-label="AI 回复" className="flex min-w-0 items-start gap-2 py-1">
        <span className="flex size-6 shrink-0 items-center justify-center rounded-sm border border-line bg-panel text-dim" aria-hidden="true">
          <Sparkles className="size-3.5" strokeWidth={1.75} />
        </span>
        <div className="min-w-0 flex-1">
          <ThinkingBlock text={message.reasoning} streaming={message.streaming} />
          {message.text ? (
            <ChatMarkdown text={message.text} />
          ) : message.streaming && !message.reasoning ? (
            <span className="inline-flex min-h-6 items-center gap-1 text-badge text-dim">
              <span className="size-1.5 animate-pulse rounded-full bg-dim motion-reduce:animate-none" />
              思考中…
            </span>
          ) : null}
          {message.error ? <p className="mt-1 text-badge leading-snug text-failed">{message.error}</p> : null}
        </div>
      </article>
    ) : null
  );
}
