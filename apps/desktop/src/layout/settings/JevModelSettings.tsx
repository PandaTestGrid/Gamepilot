/**
 * 设置 → Jev 模型：Base URL / 模型 ID / API Key，和「AI 模型 / 操作模型」同一套本机配置方式。
 *
 * Key 只存 localStorage，运行 Jev 时随请求一次性交给引擎；不写工作流文件。
 */
import { type ReactNode, useState } from 'react';

import { jevTest } from '@/lib/jev/jev-rpc';
import { DEFAULT_JEV_CONFIG, useJevModelStore } from '@/stores/jevModel.store';

const inputCls =
  'h-6 w-full rounded-sm border border-line bg-canvas px-1.5 text-badge text-fg focus:border-brand focus:outline-none';

function Field({ label, hint, children }: { readonly label: string; readonly hint?: string; readonly children: ReactNode }): ReactNode {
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

export function JevModelSettings(): ReactNode {
  const config = useJevModelStore((state) => state.config);
  const update = useJevModelStore((state) => state.update);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const test = async (): Promise<void> => {
    setBusy(true);
    setMessage(null);
    try {
      const result = await jevTest({
        baseUrl: config.baseUrl.trim(),
        model: config.model.trim(),
        apiKey: config.apiKey.trim(),
      });
      setMessage({
        ok: true,
        text: `连接成功${result.model ? ` · ${result.model}` : ''}${typeof result.inputTokens === 'number' ? ` · ${result.inputTokens} input tokens` : ''}`,
      });
    } catch (cause) {
      setMessage({ ok: false, text: cause instanceof Error ? cause.message : String(cause) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2.5">
      <p className="text-[10px] leading-snug text-faint">
        TypeSafe System One 接口（默认公司 tokenapi 代理）。Key 只存本机，运行 AI 时随请求一次性传给引擎。
      </p>

      <div className="grid grid-cols-2 gap-2 rounded-sm border border-line p-2">
        <Field label="Base URL">
          <input
            data-testid="jev-model-base-url"
            value={config.baseUrl}
            placeholder={DEFAULT_JEV_CONFIG.baseUrl}
            onChange={(event) => update({ baseUrl: event.target.value })}
            className={inputCls}
          />
        </Field>
        <Field label="模型 ID">
          <input
            data-testid="jev-model-id"
            value={config.model}
            placeholder={DEFAULT_JEV_CONFIG.model}
            onChange={(event) => update({ model: event.target.value })}
            className={inputCls}
          />
        </Field>
        <div className="col-span-2">
          <Field label="API Key" hint="只存本机">
            <input
              data-testid="jev-model-key"
              type="password"
              value={config.apiKey}
              placeholder="Bearer token"
              onChange={(event) => update({ apiKey: event.target.value })}
              className={inputCls}
            />
          </Field>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-testid="jev-model-test"
          disabled={busy || !config.baseUrl.trim() || !config.model.trim() || !config.apiKey.trim()}
          onClick={() => void test()}
          className="h-6 rounded-sm bg-brand px-2 text-badge font-medium text-[#0b0d12] hover:opacity-90 disabled:opacity-40"
        >
          {busy ? '测试中…' : '测试连接'}
        </button>
        <button
          type="button"
          onClick={() => update(DEFAULT_JEV_CONFIG)}
          className="h-6 rounded-sm border border-line px-2 text-badge text-dim hover:text-fg"
        >
          恢复默认
        </button>
        {message ? (
          <span
            role={message.ok ? undefined : 'alert'}
            className={`text-badge ${message.ok ? 'text-ok' : 'text-failed'}`}
          >
            {message.text}
          </span>
        ) : null}
      </div>
    </div>
  );
}
