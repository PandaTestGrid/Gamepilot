/**
 * 设置 → AI 模型：增删改多个 OpenAI 兼容模型，会话栏里可随时切换。
 *
 * 模型名是自由输入（通配）：任何服务端模型 ID 都能填；也可以点「拉取模型」
 * 从 `/models` 读列表。API Key 只存本地。
 */
import { Bot, RefreshCw, Trash2 } from 'lucide-react';
import { type ReactNode, useState } from 'react';

import { aiListModels } from '@/lib/rpc';
import {
  DEFAULT_MAX_TOOL_TURNS,
  MIN_TOOL_TURNS,
  UNLIMITED_TOOL_TURNS,
  useAiAgentStore,
} from '@/stores/aiAgent.store';
import { useAiModelsStore } from '@/stores/aiModels.store';
import { cn } from '@/lib/utils';

interface FormState {
  label: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  contextWindow: string;
}

const EMPTY_FORM: FormState = { label: '', baseUrl: '', apiKey: '', model: '', contextWindow: '' };
const MIN_CONTEXT_WINDOW = 8192;
const MAX_CONTEXT_WINDOW = 1_000_000;

function parseContextWindow(raw: string): number | undefined | null {
  const value = raw.trim();
  if (!value) return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < MIN_CONTEXT_WINDOW || parsed > MAX_CONTEXT_WINDOW) return null;
  return parsed;
}

const inputCls =
  'h-6 w-full rounded-sm border border-line bg-canvas px-1.5 text-badge text-fg focus:border-brand focus:outline-none';

function Field({
  label,
  hint,
  children,
}: {
  readonly label: string;
  readonly hint?: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <label className="block space-y-0.5">
      <span className="flex items-baseline gap-1 text-badge text-fg">
        {label}
        {hint ? <span className="text-[10px] font-normal text-faint">{hint}</span> : null}
      </span>
      {children}
    </label>
  );
}

export function AiModelSettings(): ReactNode {
  const models = useAiModelsStore((state) => state.models);
  const activeId = useAiModelsStore((state) => state.activeId);
  const add = useAiModelsStore((state) => state.add);
  const update = useAiModelsStore((state) => state.update);
  const remove = useAiModelsStore((state) => state.remove);
  const setActive = useAiModelsStore((state) => state.setActive);
  const maxToolTurns = useAiAgentStore((state) => state.maxToolTurns);
  const setMaxToolTurns = useAiAgentStore((state) => state.setMaxToolTurns);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [remoteModels, setRemoteModels] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const unlimitedTurns = maxToolTurns <= UNLIMITED_TOOL_TURNS;

  const patch = (value: Partial<FormState>): void => setForm((current) => ({ ...current, ...value }));

  const save = (): void => {
    const label = form.label.trim() || form.model.trim() || '未命名模型';
    const baseUrl = form.baseUrl.trim();
    if (!baseUrl) {
      setError('Base URL 不能为空');
      return;
    }
    const contextWindow = parseContextWindow(form.contextWindow);
    if (contextWindow === null) {
      setError(`上下文窗口需为 ${MIN_CONTEXT_WINDOW}–${MAX_CONTEXT_WINDOW} 的整数`);
      return;
    }
    setError('');
    if (editingId) {
      update(editingId, { label, baseUrl, apiKey: form.apiKey.trim(), model: form.model.trim(), contextWindow });
    } else {
      add({ label, baseUrl, apiKey: form.apiKey.trim(), model: form.model.trim(), contextWindow });
    }
    setEditingId(null);
    setForm(EMPTY_FORM);
    setRemoteModels([]);
  };

  const startEdit = (id: string): void => {
    const item = models.find((model) => model.id === id);
    if (!item) {
      return;
    }
    setEditingId(id);
    setForm({ label: item.label, baseUrl: item.baseUrl, apiKey: item.apiKey, model: item.model, contextWindow: item.contextWindow ? String(item.contextWindow) : '' });
    setError('');
  };

  const fetchModels = async (): Promise<void> => {
    setBusy(true);
    setError('');
    try {
      const result = await aiListModels({ baseUrl: form.baseUrl.trim(), apiKey: form.apiKey.trim() });
      setRemoteModels(result.models);
      if (result.models.length === 0) {
        setError('服务端没有返回模型列表；可以直接手填模型名（支持任意/通配模型）');
      }
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : String(exc));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2.5">
      <p className="text-[10px] leading-snug text-faint">
        任意 OpenAI 兼容服务（OpenAI / DeepSeek / Ollama / vLLM / one-api…），模型名自由填写（通配）； Key
        只存本机。会话栏顶部可切换模型。
      </p>

      <div className="flex items-center justify-between gap-2 rounded-sm border border-line px-2 py-1.5">
        <div className="min-w-0">
          <p className="text-badge text-fg">工具调用轮数上限</p>
          <p className="text-[10px] leading-snug text-faint">
            一轮 = 一次「模型决定 → 调工具 → 回结果」。复杂任务（战斗里反复看画面）可调大。
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <label className="flex items-center gap-1 text-badge text-dim">
            <input
              type="checkbox"
              data-testid="ai-unlimited-tool-turns"
              checked={unlimitedTurns}
              onChange={(event) =>
                setMaxToolTurns(
                  event.target.checked ? UNLIMITED_TOOL_TURNS : DEFAULT_MAX_TOOL_TURNS,
                )
              }
              className="size-3 accent-[var(--brand)]"
            />
            不限
          </label>
          {unlimitedTurns ? null : (
            <input
              type="number"
              data-testid="ai-max-tool-turns"
              min={MIN_TOOL_TURNS}
              value={maxToolTurns}
              onChange={(event) =>
                setMaxToolTurns(
                  event.target.value === ''
                    ? DEFAULT_MAX_TOOL_TURNS
                    : Number(event.target.value),
                )
              }
              className="h-6 w-16 shrink-0 rounded-sm border border-line bg-canvas px-1 text-right text-badge text-fg focus:border-brand focus:outline-none"
            />
          )}
        </div>
      </div>

      <div className="space-y-2 rounded-sm border border-line p-2">
        <p className="text-badge font-medium text-fg">{editingId ? '编辑模型' : '添加模型'}</p>
        <div className="grid grid-cols-2 gap-2">
          <Field label="名称">
            <input
              data-testid="ai-model-label"
              value={form.label}
              placeholder="例如 DeepSeek V3"
              onChange={(event) => patch({ label: event.target.value })}
              className={inputCls}
            />
          </Field>
          <Field label="模型 ID" hint="可留空 / 通配">
            <div className="flex gap-1">
              <input
                data-testid="ai-model-id"
                value={form.model}
                list="ai-model-remote-options"
                placeholder="deepseek-chat / 任意模型"
                onChange={(event) => patch({ model: event.target.value })}
                className={inputCls}
              />
              {remoteModels.length > 0 ? (
                <datalist id="ai-model-remote-options">
                  {remoteModels.map((item) => (
                    <option key={item} value={item} />
                  ))}
                </datalist>
              ) : null}
              <button
                type="button"
                title="从服务端拉取模型列表（也可以直接手填）"
                onClick={() => void fetchModels()}
                disabled={busy || !form.baseUrl.trim()}
                className="flex h-6 w-7 shrink-0 items-center justify-center rounded-sm border border-line text-dim hover:bg-raised hover:text-fg disabled:opacity-40"
              >
                <RefreshCw className={cn('size-3', busy && 'animate-spin')} />
              </button>
            </div>
          </Field>
        </div>
        <Field label="Base URL">
          <input
            data-testid="ai-model-base-url"
            value={form.baseUrl}
            placeholder="https://api.openai.com/v1"
            onChange={(event) => patch({ baseUrl: event.target.value })}
            className={inputCls}
          />
        </Field>
        <Field label="上下文窗口" hint={`留空默认 ${32768}`}>
          <input
            data-testid="ai-model-context-window"
            type="number"
            min={MIN_CONTEXT_WINDOW}
            max={MAX_CONTEXT_WINDOW}
            value={form.contextWindow}
            placeholder="32768"
            onChange={(event) => patch({ contextWindow: event.target.value })}
            className={inputCls}
          />
        </Field>
        <Field label="API Key" hint="本地模型可留空">
          <input
            data-testid="ai-model-key"
            type="password"
            value={form.apiKey}
            placeholder="sk-…"
            onChange={(event) => patch({ apiKey: event.target.value })}
            className={inputCls}
          />
        </Field>
        {error ? <p className="text-badge leading-snug text-failed">{error}</p> : null}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            data-testid="ai-model-save"
            onClick={save}
            className="h-6 rounded-sm bg-brand px-2 text-badge font-medium text-[#0b0d12] hover:opacity-90"
          >
            {editingId ? '保存修改' : '添加'}
          </button>
          {editingId ? (
            <button
              type="button"
              onClick={() => {
                setEditingId(null);
                setForm(EMPTY_FORM);
                setRemoteModels([]);
                setError('');
              }}
              className="h-6 rounded-sm border border-line px-2 text-badge text-dim hover:text-fg"
            >
              取消
            </button>
          ) : null}
        </div>
      </div>

      <div className="space-y-1">
        <p className="text-badge font-medium text-fg">
          已配置 <span className="text-[10px] font-normal text-faint">{models.length} 个</span>
        </p>
        {models.length === 0 ? (
          <p className="rounded-sm border border-dashed border-line px-2 py-2 text-center text-[10px] text-faint">
            还没有模型；添加后 AI 会话栏会出现模型切换和真实回复。
          </p>
        ) : (
          models.map((item) => (
            <div
              key={item.id}
              className={cn(
                'flex items-center gap-2 rounded-sm border px-2 py-1.5',
                item.id === activeId ? 'border-brand/50 bg-raised/40' : 'border-line',
              )}
            >
              <Bot className="size-3.5 shrink-0 text-brand" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-badge text-fg">{item.label}</p>
                <p className="truncate text-[10px] text-faint">
                  {item.model || '（服务端默认模型）'} · {item.baseUrl}
                </p>
              </div>
              {item.id === activeId ? (
                <span className="shrink-0 rounded-sm bg-brand/15 px-1 text-[10px] text-brand">当前</span>
              ) : (
                <button
                  type="button"
                  onClick={() => setActive(item.id)}
                  className="shrink-0 text-[10px] text-dim hover:text-fg"
                >
                  设为当前
                </button>
              )}
              <button
                type="button"
                onClick={() => startEdit(item.id)}
                className="shrink-0 text-[10px] text-dim hover:text-fg"
              >
                编辑
              </button>
              <button
                type="button"
                aria-label={`删除模型 ${item.label}`}
                onClick={() => remove(item.id)}
                className="flex size-5 shrink-0 items-center justify-center rounded-sm text-dim hover:bg-raised hover:text-failed"
              >
                <Trash2 className="size-3" />
              </button>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
