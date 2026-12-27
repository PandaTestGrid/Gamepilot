import { useCallback, useEffect, useRef, useState } from 'react';
import { Brain, CircleAlert, Send, Settings2, Square, Trash2 } from 'lucide-react';
import { errorText, memoryCall } from './api';
import { AiActionCard } from './AiActionCard';
import { AiToolCard } from './AiToolCard';
import type { AiActionPart, AiEvent, AiPart, AiUiMessage } from './aiTypes';
import type { JobSnapshot } from './types';
import './ai-panel.css';

interface AiConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
}

interface AiResult {
  message?: string;
  reasoning?: string;
  cancelled?: boolean;
}

interface SavedChat {
  messages?: AiUiMessage[];
  jobId?: string | null;
  cursor?: number;
  activeAssistantId?: string | null;
}

interface ChatSession {
  jobId: string | null;
  cursor: number;
  activeAssistantId: string | null;
}

const EMPTY_SESSION: ChatSession = { jobId: null, cursor: 0, activeAssistantId: null };

function isUiMessage(value: unknown): value is AiUiMessage {
  if (!value || typeof value !== 'object') return false;
  const item = value as { id?: unknown; role?: unknown };
  return typeof item.id === 'string' && (item.role === 'user' || item.role === 'assistant');
}

let sequence = 0;
function nextId(): string {
  sequence += 1;
  return `ai-${Date.now().toString(36)}-${sequence}`;
}

function applyEvent(message: AiUiMessage, event: AiEvent): AiUiMessage {
  const parts: AiPart[] = message.parts ? [...message.parts] : [];
  let stopped = message.stopped;
  if (event.type === 'delta') {
    const last = parts[parts.length - 1];
    if (last && last.kind === 'text') {
      parts[parts.length - 1] = { ...last, text: last.text + event.text };
    } else {
      parts.push({ kind: 'text', text: event.text });
    }
  } else if (event.type === 'reasoning') {
    const last = parts[parts.length - 1];
    if (last && last.kind === 'reasoning') {
      parts[parts.length - 1] = { ...last, text: last.text + event.text };
    } else {
      parts.push({ kind: 'reasoning', text: event.text });
    }
  } else if (event.type === 'tool_start') {
    if (!parts.some((part) => part.kind === 'tool' && part.callId === event.callId)) {
      parts.push({
        kind: 'tool',
        callId: event.callId,
        name: event.name,
        arguments: event.arguments,
        status: 'running',
      });
    }
  } else if (event.type === 'tool_end') {
    const index = parts.findIndex((part) => part.kind === 'tool' && part.callId === event.callId);
    if (index >= 0) {
      const part = parts[index];
      if (part && part.kind === 'tool') {
        parts[index] = {
          ...part,
          status: event.ok === false ? 'error' : 'done',
          ...(event.result !== undefined ? { result: event.result } : {}),
          ...(event.error ? { error: event.error } : {}),
        };
      }
    } else {
      parts.push({
        kind: 'tool',
        callId: event.callId,
        name: event.name ?? 'tool',
        status: event.ok === false ? 'error' : 'done',
        result: event.result,
        error: event.error,
      });
    }
  } else if (event.type === 'user_action') {
    if (!parts.some((part) => part.kind === 'action' && part.requestId === event.requestId)) {
      parts.push({
        kind: 'action',
        requestId: event.requestId,
        prompt: event.prompt,
        options: Array.isArray(event.options) && event.options.length ? event.options : ['已完成', '取消'],
      });
    }
  } else if (event.type === 'user_action_resolved') {
    const index = parts.findIndex(
      (part) => part.kind === 'action' && part.requestId === event.requestId,
    );
    if (index >= 0) {
      const part = parts[index];
      if (part && part.kind === 'action') {
        parts[index] = { ...part, answer: event.response };
      }
    }
  } else if (event.type === 'error') {
    parts.push({ kind: 'error', message: event.message });
  } else if (event.type === 'cancelled') {
    stopped = true;
    for (let index = 0; index < parts.length; index += 1) {
      const part = parts[index];
      if (part?.kind === 'tool' && part.status === 'running') {
        parts[index] = { ...part, status: 'cancelled' };
      } else if (part?.kind === 'action' && part.answer === undefined) {
        parts[index] = { ...part, expired: true };
      }
    }
  }
  return { ...message, parts, stopped };
}

function finalizeMessage(
  message: AiUiMessage,
  result: AiResult,
  error?: string,
): AiUiMessage {
  const parts: AiPart[] = message.parts ? [...message.parts] : [];
  const stopped = Boolean(message.stopped || result.cancelled);
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    if (part?.kind === 'tool' && part.status === 'running') {
      parts[index] = { ...part, status: stopped ? 'cancelled' : 'done' };
    } else if (part?.kind === 'action' && part.answer === undefined && (stopped || Boolean(error))) {
      parts[index] = { ...part, expired: true };
    }
  }
  const hasText = parts.some((part) => part.kind === 'text' && part.text.trim());
  if (!hasText && result.message) {
    parts.push({ kind: 'text', text: result.message });
  }
  if (error && !parts.some((part) => part.kind === 'error' && part.message === error)) {
    parts.push({ kind: 'error', message: error });
  }
  return { ...message, parts, stopped };
}

function markInterrupted(message: AiUiMessage): AiUiMessage {
  const parts: AiPart[] = (message.parts ?? []).map((part) => {
    if (part.kind === 'tool' && part.status === 'running') {
      return { ...part, status: 'cancelled' as const };
    }
    if (part.kind === 'action' && part.answer === undefined) {
      return { ...part, expired: true };
    }
    return part;
  });
  return { ...message, parts, stopped: true, interrupted: true };
}

function historyOf(messages: AiUiMessage[]): { role: 'user' | 'assistant'; content: string }[] {
  const history: { role: 'user' | 'assistant'; content: string }[] = [];
  for (const message of messages.slice(-24)) {
    if (message.role === 'user') {
      const content = (message.text ?? '').trim();
      if (content) history.push({ role: 'user', content });
      continue;
    }
    const content = (message.parts ?? [])
      .filter((part) => part.kind === 'text')
      .map((part) => part.text)
      .join('\n')
      .trim();
    if (content) history.push({ role: 'assistant', content });
  }
  return history;
}

export function AiPanel({ deviceId }: { deviceId?: string }) {
  const [config, setConfig] = useState<AiConfig>({ baseUrl: '', apiKey: '', model: '' });
  const [showConfig, setShowConfig] = useState(false);
  const [messages, setMessages] = useState<AiUiMessage[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [cancelRequested, setCancelRequested] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const [session, setSession] = useState<ChatSession>(EMPTY_SESSION);
  const [hydrated, setHydrated] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const activeJob = useRef<string | null>(null);
  const stickToBottom = useRef(true);
  const saveState = useRef<{ messages: AiUiMessage[]; session: ChatSession }>({
    messages: [],
    session: EMPTY_SESSION,
  });
  const lastSave = useRef(0);

  useEffect(() => {
    queueMicrotask(() => {
      void memoryCall<AiConfig>('ai.getConfig')
        .then((value) => {
          const loaded = {
            baseUrl: value.baseUrl ?? '',
            apiKey: value.apiKey ?? '',
            model: value.model ?? '',
          };
          setConfig(loaded);
          if (!loaded.baseUrl.trim() || !loaded.model.trim()) setShowConfig(true);
        })
        .catch((cause: unknown) => setError(errorText(cause)));
    });
  }, []);

  useEffect(() => {
    if (!stickToBottom.current || !scroller.current) return;
    scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [messages, busy]);

  useEffect(() => {
    if (!hydrated) return;
    saveState.current = { messages, session };
    const save = (): void => {
      lastSave.current = Date.now();
      void memoryCall('ai.saveChat', {
        messages: saveState.current.messages,
        jobId: saveState.current.session.jobId,
        cursor: saveState.current.session.cursor,
        activeAssistantId: saveState.current.session.activeAssistantId,
      }).catch(() => undefined);
    };
    const wait = Math.max(0, 280 - (Date.now() - lastSave.current));
    const timer = window.setTimeout(save, wait);
    return () => window.clearTimeout(timer);
  }, [messages, session, hydrated]);

  const runJob = useCallback(
    async (
      jobId: string,
      assistantId: string,
      startCursor: number,
      resuming = false,
    ): Promise<void> => {
      let cursor = startCursor;
      try {
        for (;;) {
          await new Promise((resolve) => window.setTimeout(resolve, 90));
          let snapshot: JobSnapshot<AiEvent>;
          try {
            snapshot = await memoryCall<JobSnapshot<AiEvent>>('job.status', {
              jobId,
              cursor,
            });
          } catch (cause) {
            if (resuming) {
              setMessages((previous) =>
                previous.map((message) =>
                  message.id === assistantId ? markInterrupted(message) : message,
                ),
              );
              setSession(EMPTY_SESSION);
              return;
            }
            throw cause;
          }
          if (snapshot.results?.length) {
            const events = snapshot.results;
            cursor = snapshot.nextCursor ?? cursor;
            setMessages((previous) =>
              previous.map((message) =>
                message.id === assistantId ? events.reduce(applyEvent, message) : message,
              ),
            );
            setSession({ jobId, cursor, activeAssistantId: assistantId });
          } else {
            const next = snapshot.nextCursor ?? cursor;
            if (next !== cursor) {
              cursor = next;
              setSession((previous) =>
                previous.jobId === jobId ? { ...previous, cursor } : previous,
              );
            }
          }
          if (snapshot.state === 'error') {
            const message = snapshot.error ?? 'AI 请求失败';
            setError(message);
            setMessages((previous) =>
              previous.map((item) =>
                item.id === assistantId ? finalizeMessage(item, {}, message) : item,
              ),
            );
            setSession(EMPTY_SESSION);
            return;
          }
          if (snapshot.state === 'done') {
            const result: AiResult = snapshot.result ?? {};
            setMessages((previous) =>
              previous.map((item) =>
                item.id === assistantId ? finalizeMessage(item, result) : item,
              ),
            );
            setSession(EMPTY_SESSION);
            return;
          }
        }
      } catch (cause) {
        const message = errorText(cause);
        if (resuming) {
          setMessages((previous) =>
            previous.map((item) =>
              item.id === assistantId ? markInterrupted(item) : item,
            ),
          );
        } else {
          setError(message);
          setMessages((previous) =>
            previous.map((item) =>
              item.id === assistantId ? finalizeMessage(item, {}, message) : item,
            ),
          );
        }
        setSession(EMPTY_SESSION);
      } finally {
        if (activeJob.current === jobId) activeJob.current = null;
        setBusy(false);
        setCancelRequested(false);
      }
    },
    [],
  );

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      void memoryCall<SavedChat>('ai.loadChat')
        .then((value) => {
          if (!active) return;
          let loaded = Array.isArray(value.messages)
            ? value.messages.filter(isUiMessage)
            : [];
          const jobId = value.jobId ?? null;
          const assistantId = value.activeAssistantId ?? null;
          let resume: { jobId: string; assistantId: string; cursor: number } | null = null;
          if (jobId && assistantId) {
            if (!loaded.some((item) => item.id === assistantId && item.role === 'assistant')) {
              loaded = [...loaded, { id: assistantId, role: 'assistant', parts: [] }];
            }
            resume = {
              jobId,
              assistantId,
              cursor:
                typeof value.cursor === 'number' && value.cursor >= 0 ? value.cursor : 0,
            };
          } else {
            loaded = loaded.map((message) =>
              message.role === 'assistant' &&
              (message.parts ?? []).some(
                (part) =>
                  (part.kind === 'tool' && part.status === 'running') ||
                  (part.kind === 'action' && part.answer === undefined),
              )
                ? markInterrupted(message)
                : message,
            );
          }
          setMessages(loaded);
          if (resume) {
            setSession({
              jobId: resume.jobId,
              cursor: resume.cursor,
              activeAssistantId: resume.assistantId,
            });
            setBusy(true);
            activeJob.current = resume.jobId;
            queueMicrotask(() => {
              void runJob(resume.jobId, resume.assistantId, resume.cursor, true);
            });
          }
        })
        .catch((cause: unknown) => {
          if (active) setError(errorText(cause));
        })
        .finally(() => {
          if (active) setHydrated(true);
        });
    });
    return () => {
      active = false;
    };
  }, [runJob]);

  async function saveConfig(): Promise<void> {
    setError('');
    setSaved('');
    try {
      await memoryCall('ai.setConfig', {
        baseUrl: config.baseUrl,
        apiKey: config.apiKey,
        model: config.model,
      });
      setSaved('已保存');
    } catch (cause) {
      setError(errorText(cause));
    }
  }

  async function respondAction(part: AiActionPart, response: string): Promise<void> {
    setMessages((previous) =>
      previous.map((message) => ({
        ...message,
        parts: message.parts?.map((item) =>
          item.kind === 'action' && item.requestId === part.requestId
            ? { ...item, answer: response }
            : item,
        ),
      })),
    );
    try {
      await memoryCall('ai.respond', { requestId: part.requestId, response });
    } catch (cause) {
      setError(errorText(cause));
      setMessages((previous) =>
        previous.map((message) => ({
          ...message,
          parts: message.parts?.map((item) =>
            item.kind === 'action' && item.requestId === part.requestId
              ? { ...item, answer: undefined }
              : item,
          ),
        })),
      );
    }
  }

  async function stop(): Promise<void> {
    const jobId = activeJob.current;
    if (!jobId) return;
    setCancelRequested(true);
    try {
      await memoryCall('job.cancel', { jobId });
    } catch (cause) {
      setError(errorText(cause));
      setCancelRequested(false);
    }
  }

  async function send(): Promise<void> {
    const text = input.trim();
    if (!text || busy) return;
    if (!config.baseUrl.trim() || !config.model.trim()) {
      setError('先配置 Base URL 和模型');
      setShowConfig(true);
      return;
    }
    const assistantId = nextId();
    const history = [...historyOf(messages), { role: 'user' as const, content: text }];
    setMessages((previous) => [
      ...previous,
      { id: nextId(), role: 'user', text },
      { id: assistantId, role: 'assistant', parts: [] },
    ]);
    setInput('');
    setBusy(true);
    setError('');
    setCancelRequested(false);
    stickToBottom.current = true;
    try {
      const started = await memoryCall<{ jobId: string }>('ai.chat', {
        deviceId: deviceId ?? '',
        messages: history,
        async: true,
      });
      activeJob.current = started.jobId;
      setSession({ jobId: started.jobId, cursor: 0, activeAssistantId: assistantId });
      await runJob(started.jobId, assistantId, 0);
    } catch (cause) {
      const message = errorText(cause);
      setError(message);
      setMessages((previous) =>
        previous.map((item) =>
          item.id === assistantId ? finalizeMessage(item, {}, message) : item,
        ),
      );
      setSession(EMPTY_SESSION);
      activeJob.current = null;
      setBusy(false);
      setCancelRequested(false);
    }
  }

  const lastId = messages[messages.length - 1]?.id;
  return (
    <div className="ai-root">
      <div className="ai-topbar">
        <button type="button" className="gp-ghost" onClick={() => setShowConfig((value) => !value)}>
          <Settings2 size={12} />
          配置
        </button>
        <span className="ai-model" title={config.model}>
          {config.model || '未配置模型'}
        </span>
        {saved ? <span className="text-confirmed">{saved}</span> : null}
        <button
          type="button"
          className="gp-ghost"
          disabled={busy || !messages.length}
          onClick={() => {
            setMessages([]);
            setSession(EMPTY_SESSION);
            setError('');
            stickToBottom.current = true;
          }}
        >
          <Trash2 size={12} />
          清空
        </button>
      </div>
      {showConfig ? (
        <div className="ai-config">
          <label className="ai-config-field">
            Base URL
            <input
              className="w-64"
              value={config.baseUrl}
              onChange={(event) => setConfig({ ...config, baseUrl: event.target.value })}
              placeholder="https://api.example.com/v1"
            />
          </label>
          <label className="ai-config-field">
            API Key
            <input
              className="w-44"
              type="password"
              value={config.apiKey}
              onChange={(event) => setConfig({ ...config, apiKey: event.target.value })}
              placeholder="sk-..."
            />
          </label>
          <label className="ai-config-field">
            模型
            <input
              className="w-40"
              value={config.model}
              onChange={(event) => setConfig({ ...config, model: event.target.value })}
              placeholder="model-name"
            />
          </label>
          <button type="button" className="gp-ghost" onClick={() => void saveConfig()}>
            保存
          </button>
        </div>
      ) : null}
      {error ? <div className="ai-error">{error}</div> : null}
      <div
        ref={scroller}
        className="ai-scroll"
        onScroll={(event) => {
          const element = event.currentTarget;
          stickToBottom.current =
            element.scrollHeight - element.scrollTop - element.clientHeight < 48;
        }}
      >
        <div className="ai-messages">
          {messages.map((message) => {
            if (message.role === 'user') {
              return (
                <div key={message.id} className="ai-msg ai-msg-user">
                  <div className="ai-bubble">{message.text}</div>
                </div>
              );
            }
            const active = busy && message.id === lastId;
            const parts = message.parts ?? [];
            return (
              <div key={message.id} className="ai-msg ai-msg-assistant">
                <div className="ai-parts">
                  {parts.map((part, index) => {
                    if (part.kind === 'text') {
                      return (
                        <div key={`${message.id}:text:${index}`} className="ai-text">
                          {part.text}
                        </div>
                      );
                    }
                    if (part.kind === 'reasoning') {
                      return (
                        <details key={`${message.id}:reasoning:${index}`} className="ai-reasoning">
                          <summary>
                            <Brain size={12} />
                            思考
                          </summary>
                          <div className="ai-reasoning-content">{part.text}</div>
                        </details>
                      );
                    }
                    if (part.kind === 'tool') {
                      return <AiToolCard key={`${message.id}:tool:${part.callId}`} part={part} />;
                    }
                    if (part.kind === 'action') {
                      return (
                        <AiActionCard
                          key={`${message.id}:action:${part.requestId}`}
                          part={part}
                          onRespond={(response) => void respondAction(part, response)}
                        />
                      );
                    }
                    return (
                      <div key={`${message.id}:error:${index}`} className="ai-part-error">
                        <CircleAlert size={13} />
                        <span>{part.message}</span>
                      </div>
                    );
                  })}
                  {active && parts.length === 0 ? (
                    <div className="ai-typing" aria-label="AI 正在响应">
                      <span className="ai-typing-dot" />
                      <span className="ai-typing-dot" />
                      <span className="ai-typing-dot" />
                    </div>
                  ) : null}
                </div>
                {message.stopped ? (
                  <div className="ai-stopped">{message.interrupted ? '已中断' : '已停止'}</div>
                ) : null}
              </div>
            );
          })}
        </div>
      </div>
      <div className="ai-composer-wrap">
        <div className="ai-composer">
          <textarea
            rows={1}
            value={input}
            disabled={busy}
            placeholder="输入指令"
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                void send();
              }
            }}
          />
          <div className="ai-composer-bar">
            {busy ? (
              <button
                type="button"
                className="ai-stop"
                disabled={cancelRequested}
                aria-label="停止"
                title="停止"
                onClick={() => void stop()}
              >
                <Square size={11} />
              </button>
            ) : (
              <button
                type="button"
                className="ai-send"
                disabled={!input.trim()}
                aria-label="发送"
                title="发送"
                onClick={() => void send()}
              >
                <Send size={14} />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
